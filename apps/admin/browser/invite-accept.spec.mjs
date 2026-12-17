import { expect, test } from "@playwright/test";

// The invitation arrives as a text message, so the link is usually opened on a phone while the
// admin site is a PC layout: a phone signs up and is shown the PC address; a PC goes straight in.
const INVITE = { id: "inv-1", role: "company_admin", email: null, phone: "01012345678", status: "pending",
  expires_at: "2099-12-24T00:00:00+00:00", company_name: "(주)예시컴퍼니", merchant_name: "그린잇 구내식당" };
const user = { id: "u-1", email: "boss@example.invalid", aud: "authenticated", role: "authenticated" };
const shot = async (page, name) => { if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/${name}.png`, fullPage: true }); };

async function open(page, { invite = INVITE, accept } = {}) {
  const seen = { accept: null, signup: false, tokens: 0, claims: 0 };
  await page.context().route("**/*", (route) => (new URL(route.request().url()).origin === "http://127.0.0.1:4175" ? route.continue() : route.abort()));
  await page.route("**/api-fixture/invites/tok-1", (route) => route.fulfill({ json: { ok: true, data: invite } }));
  await page.route("**/api-fixture/invites/tok-1/accept", (route) => {
    seen.accept = route.request().postDataJSON();
    return accept ? route.fulfill(accept) : route.fulfill({ json: { ok: true, data: { email: seen.accept.email ?? invite.email, invite_status: "accepted" } } });
  });
  await page.route("**/api-fixture/invites/tok-1/claim", (route) => { seen.claims += 1; return route.fulfill({ json: { ok: true, data: { invite_status: "accepted" } } }); });
  await page.route("**/auth-fixture/auth/v1/signup**", (route) => { seen.signup = true; return route.abort(); });
  await page.route("**/auth-fixture/auth/v1/logout**", (route) => route.fulfill({ status: 204, body: "" }));
  await page.route("**/auth-fixture/auth/v1/token**", (route) => { seen.tokens += 1; return route.fulfill({ json: {
    access_token: "a.b.c", token_type: "bearer", expires_in: 3600, expires_at: 4102444800, refresh_token: "r", user } }); });
  await page.route("**/api-fixture/me**", (route) => route.fulfill({ status: 401, json: { detail: { code: "x" } } }));
  await page.goto("/?invite=tok-1");
  await expect(page.getByRole("button", { name: "가입하기" })).toBeEnabled();
  return seen;
}

test("on a PC the invite creates the account on the server, never calls public signup, and goes straight in", async ({ page }) => {
  const seen = await open(page, { invite: { ...INVITE, email: "boss@example.invalid" } });
  await expect(page.getByLabel("이메일")).toHaveValue("boss@example.invalid");
  await page.getByLabel("비밀번호").fill("long-enough-pass");
  await page.getByLabel("이름").fill("대표");
  await page.getByRole("button", { name: "가입하기" }).click();
  await expect(page.getByText("가입과 초대 연결이 완료됐어요", { exact: false })).toBeVisible();
  expect(seen.accept).toEqual({ password: "long-enough-pass", display_name: "대표", email: null, phone: "01012345678" });
  expect(seen.signup).toBe(false);
  expect(seen.tokens).toBe(1);                                   // signed in at once
});

test("on a phone the page names who invites, fits one screen, and sign-up ends on the PC address instead of the dashboard", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const seen = await open(page);
  await expect(page.getByRole("heading", { name: /\(주\)예시컴퍼니\s*관리자 가입/ })).toBeVisible();
  await expect(page.getByText("그린잇 구내식당의 초대 · 12월 24일까지")).toBeVisible();
  await expect(page.getByText(/pending|권한|상태/)).toHaveCount(0);                 // the old status table is gone
  await expect(page.getByLabel("휴대폰 번호")).toHaveValue("010-1234-5678");        // the number the text went to
  const layout = await page.evaluate(() => ({ wide: document.documentElement.scrollWidth, width: innerWidth,
    button: document.querySelector("form .primary").getBoundingClientRect().bottom }));
  expect(layout.wide).toBeLessThanOrEqual(layout.width);
  expect(layout.button).toBeLessThanOrEqual(844);                // the sign-up button is on the first screen
  await shot(page, "invite-phone-1-form");

  await page.getByLabel("이메일").fill("boss@example.invalid");
  await page.getByLabel("비밀번호").fill("long-enough-pass");
  await page.getByLabel("휴대폰 번호").fill("02-123-4567");
  await page.getByRole("button", { name: "가입하기" }).click();
  await expect(page.getByText("휴대폰 번호를 010으로 시작하는 숫자로 입력해 주세요.")).toBeVisible();
  expect(seen.accept).toBeNull();
  await page.getByLabel("휴대폰 번호").fill("010-9999-8888");
  await page.getByRole("button", { name: "가입하기" }).click();

  await expect(page.getByRole("heading", { name: "가입이 끝났어요" })).toBeVisible();
  expect(seen.accept).toEqual({ password: "long-enough-pass", display_name: null, email: "boss@example.invalid", phone: "01099998888" });
  expect(seen.tokens).toBe(0);                                   // not signed in: the dashboard is not opened on the phone
  const card = page.locator(".invite-done-card");
  await expect(card.locator("dd")).toHaveText(["127.0.0.1:4175", "boss@example.invalid"]);
  await expect(page.getByText("관리페이지는 PC에서 이용해 주세요.", { exact: false })).toBeVisible();
  await shot(page, "invite-phone-2-done");

  // Someone in a hurry can still open it on the phone.
  await page.getByRole("button", { name: "그냥 폰에서 열기" }).click();
  await expect.poll(() => seen.tokens).toBe(1);
  await expect.poll(() => new URL(page.url()).search).toBe("");
});

test("on a phone an existing login gets the company added and is told to switch on a PC", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const seen = await open(page, { accept: { status: 409, json: { detail: { code: "EMAIL_ALREADY_REGISTERED", message: "이미 가입된 이메일이에요" } } } });
  await page.getByLabel("이메일").fill("boss@example.invalid");     // a texted invitation has no address: the typed one is used
  await page.getByLabel("비밀번호").fill("the-existing-password");
  await page.getByRole("button", { name: "가입하기" }).click();
  await expect(page.getByRole("heading", { name: "업체가 추가됐어요" })).toBeVisible();
  await expect(page.getByText("업체 전환", { exact: true })).toBeVisible();
  expect(seen.claims).toBe(1);
  await shot(page, "invite-phone-3-added");
});
