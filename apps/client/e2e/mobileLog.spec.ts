import { test, expect } from "@playwright/test";

test("the battle log scrolls on a phone", async ({ browser, baseURL }) => {
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 375, height: 667 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await context.newPage();
  await page.goto("/play?animSpeed=0");
  await page.getByRole("button", { name: /SINGLE PLAYER/i }).click();
  await expect(page.getByRole("option", { name: /Brock/i })).toBeVisible({ timeout: 10000 });
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: /START BATTLE/i }).click();
  await expect(page.getByText(/TURN 1/i)).toBeVisible({ timeout: 10000 });
  await page.getByRole("button", { name: "Toggle Battle Log Panel" }).click();

  const list = page.getByRole("dialog", { name: "Battle Log" }).locator("div.overflow-y-auto.space-y-1");
  await expect(list).toBeVisible();
  // Stand-in for a long battle: repeat the first entry many times.
  await list.evaluate((el) => {
    for (let i = 0; i < 60; i++) el.appendChild(el.firstElementChild!.cloneNode(true));
  });

  // The list must stay on screen and hold more than it shows.
  const box = (await list.boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(667);
  expect(await list.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(100);

  // Swipe up with real touch events.
  const touch = await context.newCDPSession(page);
  const x = Math.round(box.x + box.width / 2);
  const from = Math.round(box.y + box.height - 30);
  await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y: from }] });
  for (let i = 1; i <= 10; i++) {
    await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: from - i * 18 }] });
    await page.waitForTimeout(20);
  }
  await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeGreaterThan(50);

  await context.close();
});
