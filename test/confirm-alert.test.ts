import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ConfigError, type SiteInput } from "../src/core/config"
import { newsletterConfirm, newsletterSignup } from "../src/core/handlers"
import { alertMail } from "../src/core/mail"
import { harness, newsletterSite, post, waitlistSite } from "./helpers"

const API = "https://robbychoate.com/api/newsletter"
const OWNER = "owner@robbychoate.com"
const EMAIL = "reader+news@example.com"
const NOW = new Date("2026-12-23T23:45:00Z")

const errors = vi.spyOn(console, "error")
beforeEach(() => void errors.mockReset().mockImplementation(() => {}))
afterEach(() => void errors.mockReset())

/** Signs up, then returns a function that presses the confirm button. Only mail sent after sign-up is left in `sent`. */
async function pending(over: Partial<SiteInput> = { confirmAlert: OWNER }, email = EMAIL) {
  const h = harness()
  const site = newsletterSite(over)
  const deps = { ...h.deps, now: () => NOW }
  await newsletterSignup(post(API, { email }), site, deps)
  await h.settle()
  const token = /t=([A-Za-z0-9_-]{43})/.exec(h.mailer.sent[0]!.text)![1]!
  h.mailer.sent.length = 0
  const confirm = (t = token, d = deps) =>
    newsletterConfirm(new Request(`${API}/confirm`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: `t=${t}` }), site, d)
  return { h, site, deps, token, confirm, status: () => h.store.newsletter.get(site.table)!.get(email)!.status }
}

const expectConfirmed = (res: Response) => {
  expect(res.status).toBe(303)
  expect(res.headers.get("location")).toBe("https://robbychoate.com/?newsletter=confirmed#newsletter")
}
const expectOneCleanLine = () => {
  expect(errors).toHaveBeenCalledTimes(1)
  const line = errors.mock.calls[0]!.join(" ")
  expect(line).toContain("subscriber alert not sent")
  expect(line).not.toContain("@")
}

describe("confirmAlert", () => {
  it("absent: confirming sends nothing", async () => {
    const p = await pending({})
    expectConfirmed(await p.confirm())
    await p.h.settle()
    expect(p.h.mailer.sent).toHaveLength(0)
    expect(errors).not.toHaveBeenCalled()
  })
  it("sends one alert to the owner, with the address and the local time, and takes no slot from the pool", async () => {
    const p = await pending()
    const quota = [...p.h.store.quota]
    p.h.store.calls.length = 0
    expectConfirmed(await p.confirm())
    await p.h.settle()
    expect(p.h.mailer.sent).toHaveLength(1)
    expect(p.h.mailer.sent[0]).toMatchObject({
      from: p.site.from,
      to: OWNER,
      subject: "New newsletter subscriber",
      text: "reader+news@example.com confirmed on Dec 23 at 5:45 pm.",
      html: "<!doctype html><html><body><p>reader+news@example.com confirmed on Dec 23 at 5:45 pm.</p></body></html>",
    })
    expect(p.h.store.calls).toEqual(["nlConfirm"])
    expect([...p.h.store.quota]).toEqual(quota)
    expect(errors).not.toHaveBeenCalled()
  })
  it.each([["its own page", {}], ["the API page", { paths: { unsubscribePage: "/api/newsletter/unsubscribe", unsubscribeApi: "/api/newsletter/unsubscribe", confirmPage: "/api/newsletter/confirm", confirmApi: "/api/newsletter/confirm" } }]])("opening the link without pressing the button sends nothing (%s)", async (_n, over) => {
    const p = await pending({ confirmAlert: OWNER, ...over })
    p.h.store.calls.length = 0
    await newsletterConfirm(new Request(`${API}/confirm?t=${p.token}`), p.site, p.deps)
    await p.h.settle()
    expect(p.h.mailer.sent).toHaveLength(0)
    expect(p.h.store.calls).toEqual([])
    expect(p.status()).toBe("pending")
  })
  it("a used, unknown, malformed or expired link sends nothing", async () => {
    const p = await pending()
    const late = { ...p.deps, now: () => new Date(NOW.getTime() + 49 * 60 * 60 * 1000) }
    for (const res of [await p.confirm("A".repeat(43)), await p.confirm("bad"), await p.confirm(undefined, late)]) expect(res.headers.get("location")).toContain("newsletter=expired")
    await p.h.settle()
    expect(p.h.mailer.sent).toHaveLength(0)
    await p.confirm()
    expect((await p.confirm()).headers.get("location")).toContain("newsletter=expired")
    await p.h.settle()
    expect(p.h.mailer.sent).toHaveLength(1)
  })
  it("the idempotency key belongs to the confirmation: the same link gives the same key, another sign-up a different one", async () => {
    const p = await pending()
    const row = p.h.store.newsletter.get(p.site.table)!.get(EMAIL)!
    const before = { ...row }
    await p.confirm()
    Object.assign(row, before)
    await p.confirm()
    await p.h.settle()
    const other = await pending()
    await other.confirm()
    await other.h.settle()
    const [a, b] = p.h.mailer.sent.map((m) => m.idempotencyKey)
    expect(a).toBe(b)
    expect(other.h.mailer.sent[0]!.idempotencyKey).not.toBe(a)
  })
  it.each([
    ["is rejected", async () => ({ ok: false as const, reason: "rejected" as const })],
    ["times out", async () => ({ ok: false as const, reason: "timeout" as const })],
    ["throws", async () => { throw new Error(`no ${EMAIL}`) }],
  ])("a send that %s leaves the subscriber confirmed and logs one line without the address", async (_n, send) => {
    const p = await pending()
    p.h.mailer.send = send
    expectConfirmed(await p.confirm())
    await p.h.settle()
    expect(p.status()).toBe("confirmed")
    expectOneCleanLine()
  })
  it("the reply does not wait for the alert", async () => {
    const p = await pending()
    let started = false
    p.h.mailer.send = () => ((started = true), new Promise(() => {}))
    const queued: (() => Promise<void>)[] = []
    expectConfirmed(await p.confirm(undefined, { ...p.deps, defer: (w) => void queued.push(w) }))
    expect(started).toBe(false)
    expect(queued).toHaveLength(1)
  })
  it("still confirms when the alert can't be scheduled", async () => {
    const p = await pending()
    expectConfirmed(await p.confirm(undefined, { ...p.deps, defer: () => { throw new Error("outside a request") } }))
    expect(p.status()).toBe("confirmed")
    expectOneCleanLine()
  })
  it("a store that only answers true still confirms, without an alert", async () => {
    const p = await pending()
    const real = p.h.store.nlConfirm
    p.h.store.nlConfirm = async (...a) => Boolean(await real(...a))
    expectConfirmed(await p.confirm())
    await p.h.settle()
    expect(p.h.mailer.sent).toHaveLength(0)
    expectOneCleanLine()
  })
  it("shows the time in the site's zone, and escapes the address in html", async () => {
    expect(alertMail("a@example.com", NOW, "America/New_York").text).toBe("a@example.com confirmed on Dec 23 at 6:45 pm.")
    expect(alertMail("a@example.com", new Date("2026-07-04T05:05:00Z")).text).toBe("a@example.com confirmed on Jul 4 at 12:05 am.")
    const p = await pending({ confirmAlert: OWNER, alertTimeZone: "UTC" }, "o'neil&co@example.com")
    await p.confirm()
    await p.h.settle()
    expect(p.h.mailer.sent[0]!.text).toBe("o'neil&co@example.com confirmed on Dec 23 at 11:45 pm.")
    expect(p.h.mailer.sent[0]!.html).toContain("<p>o&#39;neil&amp;co@example.com confirmed")
  })
  it.each(["", "nope", "Robby <a@example.com>", "a@example.com, b@example.com", " a@example.com", "a@example.com\r\nBcc: b@example.com", 42, null])("rejects %j as the address", (v) => {
    expect(() => newsletterSite({ confirmAlert: v as string })).toThrow(ConfigError)
  })
  it("is newsletter-only, and checks the time zone", () => {
    expect(() => waitlistSite({ confirmAlert: OWNER })).toThrow(ConfigError)
    expect(() => newsletterSite({ confirmAlert: OWNER, alertTimeZone: "Dallas" })).toThrow(ConfigError)
    expect(() => newsletterSite({ alertTimeZone: "UTC" })).toThrow(ConfigError)
  })
})
