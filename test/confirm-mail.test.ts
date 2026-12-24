import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ConfigError, type ConfirmMail, type SiteInput } from "../src/core/config"
import { newsletterSignup } from "../src/core/handlers"
import { confirmationMail, esc, renderMail } from "../src/core/mail"
import { harness, newsletterSite, post, waitlistSite } from "./helpers"

const URL = "https://robbychoate.com/api/newsletter"
const EMAIL = "a@example.com"
const LINK_RE = /https:\/\/robbychoate\.com\/newsletter\/confirm\?t=[A-Za-z0-9_-]{43}/

const designed = ({ link }: { link: string }) => ({ subject: "Designed", text: `Go: ${link}`, html: `<a href="${esc(link)}">Go</a>` })

async function signUp(confirmMail: unknown, h = harness(), now?: Date) {
  const site = newsletterSite({ confirmMail: confirmMail as ConfirmMail })
  const res = await newsletterSignup(post(URL, { email: EMAIL }), site, now ? { ...h.deps, now: () => now } : h.deps)
  expect(res.status).toBe(200)
  await h.settle()
  return { h, site }
}

function expectStandard({ h, site }: Awaited<ReturnType<typeof signUp>>) {
  expect(h.mailer.sent).toHaveLength(1)
  const { subject, text, html } = h.mailer.sent[0]!
  const link = LINK_RE.exec(text)![0]
  expect({ subject, text, html }).toEqual({ subject: "Confirm", ...renderMail(site.copy.confirm!, link, site.signer) })
}

const errors = vi.spyOn(console, "error")
beforeEach(() => void errors.mockReset().mockImplementation(() => {}))
afterEach(() => void errors.mockReset())

describe("confirmMail", () => {
  it("absent: sends the standard email", async () => {
    expectStandard(await signUp(undefined))
    expect(errors).not.toHaveBeenCalled()
  })
  it("the standard email is exactly this, byte for byte", async () => {
    const { h } = await signUp(undefined)
    const { subject, text, html } = h.mailer.sent[0]!
    const link = LINK_RE.exec(text)![0]
    expect(subject).toBe("Confirm")
    expect(text).toBe(`Hi,\n\nConfirm body\n\n${link}\n\nnote\n\nRobby Choate`)
    expect(html).toBe(`<!doctype html><html><body style="margin:0;padding:24px;font:16px/1.5 -apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#1a1917;background:#fff">
<p>Hi,</p>
<p>Confirm body</p>
<p><a href="${link}" style="display:inline-block;padding:10px 16px;border-radius:8px;background:#1a1917;color:#fff;text-decoration:none">Open</a></p><p style="color:#666;font-size:14px">note</p>
<p>Robby Choate</p>
</body></html>`)
  })
  it("sends the site's own subject, text and html, with the live link", async () => {
    const { h, site } = await signUp(designed)
    const m = h.mailer.sent[0]!
    const link = LINK_RE.exec(m.text)![0]
    expect(m).toMatchObject({ from: site.from, to: EMAIL, replyTo: site.replyTo, ...designed({ link }) })
    expect(errors).not.toHaveBeenCalled()
  })
  it.each([["null", null], ["undefined", undefined]])("returning %s sends the standard email without a log line", async (_n, value) => {
    expectStandard(await signUp(() => value))
    expect(errors).not.toHaveBeenCalled()
  })
  it("gets the handler's own clock, so a design can end on a date", async () => {
    const end = new Date("2027-01-02T06:00:00Z")
    const seen: Date[] = []
    const until: ConfirmMail = (ctx) => (seen.push(ctx.now), ctx.now < end ? designed(ctx) : null)
    const before = new Date(end.getTime() - 1)
    expect((await signUp(until, harness(), before)).h.mailer.sent[0]!.subject).toBe("Designed")
    expectStandard(await signUp(until, harness(), end))
    expect(seen).toEqual([before, end])
  })
  it.each<[string, (ctx: { link: string; now: Date }) => unknown]>([
    ["throws", ({ link }) => { throw new Error(`bad ${link} ${EMAIL}`) }],
    ["returns a string", () => "hello"],
    ["is async", async (ctx) => designed(ctx)],
    ["is async and rejects", async () => { throw new Error("late") }],
    ["has no subject", (ctx) => ({ ...designed(ctx), subject: undefined })],
    ["has a blank subject", (ctx) => ({ ...designed(ctx), subject: " " })],
    ["has a line break in the subject", (ctx) => ({ ...designed(ctx), subject: "a\r\nBcc: b" })],
    ["has no text", (ctx) => ({ ...designed(ctx), text: undefined })],
    ["has empty text", (ctx) => ({ ...designed(ctx), text: "" })],
    ["has no html", (ctx) => ({ ...designed(ctx), html: undefined })],
    ["has empty html", (ctx) => ({ ...designed(ctx), html: "" })],
    ["has text without the link", (ctx) => ({ ...designed(ctx), text: "no link" })],
    ["has html without the link", (ctx) => ({ ...designed(ctx), html: "<p>no link</p>" })],
  ])("a template that %s falls back to the standard email and logs one line without the address or link", async (_n, confirmMail) => {
    expectStandard(await signUp(confirmMail))
    expect(errors).toHaveBeenCalledTimes(1)
    const line = errors.mock.calls[0]!.join(" ")
    expect(line).toContain("confirmMail")
    expect(line).not.toContain(EMAIL)
    expect(line).not.toMatch(LINK_RE)
  })
  it.each(["subject", "text", "html"])("a promise left un-awaited as %s that rejects is handled, and the standard email still goes out", async (field) => {
    const unhandled = vi.fn()
    process.on("unhandledRejection", unhandled)
    try {
      expectStandard(await signUp((ctx: { link: string }) => ({ ...designed(ctx), [field]: Promise.reject(new Error(`bad ${ctx.link}`)) })))
      await new Promise((r) => setTimeout(r, 10))
    } finally {
      process.off("unhandledRejection", unhandled)
    }
    expect(unhandled).not.toHaveBeenCalled()
    expect(errors).toHaveBeenCalledTimes(1)
    expect(errors.mock.calls[0]!.join(" ")).not.toMatch(LINK_RE)
  })
  it.each([["escaped", esc], ["plain", (s: string) => s]])("the link check accepts an %s link in html", (_n, f) => {
    const link = "https://robbychoate.com/c?a=1&t=2"
    const site = newsletterSite({ confirmMail: () => ({ subject: "Designed", text: link, html: `<a href="${f(link)}">Go</a>` }) })
    expect(confirmationMail(site, link, new Date()).subject).toBe("Designed")
  })
  it("a rejected designed send gives the slot back and restores the row", async () => {
    const h = harness()
    h.mailer.mode = "fail"
    const { site } = await signUp(designed, h)
    expect(h.store.calls).toContain("giveBack")
    expect(h.store.newsletter.get(site.table)!.get(EMAIL)).toMatchObject({ confirm_sent_at: null, confirm_sends: 0 })
    for (let i = 0; i < site.poolLimit; i++) expect(await h.store.takeSend(site.pool, site.poolLimit)).toBeTruthy()
  })
  it("defineSite rejects a non-function, and any confirmMail on a waitlist", () => {
    expect(() => newsletterSite({ confirmMail: "x" } as unknown as Partial<SiteInput>)).toThrow(ConfigError)
    expect(() => waitlistSite({ confirmMail: designed })).toThrow(ConfigError)
  })
})
