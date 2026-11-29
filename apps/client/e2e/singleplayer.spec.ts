import { test, expect } from "@playwright/test";

test.describe("Single-Player Pokédex Campaign E2E", () => {
  for (const vp of [
    { name: "Desktop", viewport: { width: 1280, height: 800 } },
    { name: "Phone360", viewport: { width: 360, height: 640 } },
  ]) {
    test(`${vp.name}: pick trainer with keyboard, play single-player battle to completion, view result`, async ({ browser }) => {
      const context = await browser.newContext({
        viewport: vp.viewport,
        reducedMotion: "reduce",
      });
      const page = await context.newPage();

      await page.goto("/?animSpeed=0");
      await expect(page.getByText("POKÉMON GEN 1")).toBeVisible();

      // Navigate down to SINGLE PLAYER and enter Trainer Select
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");

      await expect(page.getByText("KANTO CHALLENGE")).toBeVisible({ timeout: 10000 });
      await expect(page.getByRole("option", { name: /Brock/i })).toBeVisible({ timeout: 10000 });

      // Select Brock (first trainer) with Enter -> opens Pre-Battle screen
      await page.keyboard.press("Enter");
      await expect(page.getByText(/YOUR GENERATED TEAM/i)).toBeVisible({ timeout: 10000 });

      // Start battle with Enter
      await page.keyboard.press("Enter");
      await expect(page.getByText(/TURN 1/i)).toBeVisible({ timeout: 10000 });

      // Play turns via Enter (advance dialogue & select moves/switches) until Result screen
      for (let step = 0; step < 200; step++) {
        const isResult = await page.getByText(/VICTORY!|DEFEAT!|DRAW MATCH!/i).isVisible();
        if (isResult) break;

        const isWaiting = await page.getByText(/Waiting for opponent/i).isVisible();
        if (!isWaiting) {
          const diag = page.locator("div[role='region']");
          if (await diag.isVisible()) {
            const skipBtn = page.getByRole("button", { name: /Skip remaining turn dialogue/i });
            if (await skipBtn.isVisible()) {
              await skipBtn.click();
            } else {
              await page.keyboard.press("Enter");
            }
          } else {
            const switchMenu = page.getByTestId("switch-menu");
            if (await switchMenu.isVisible()) {
              await page.keyboard.press("Enter");
            } else {
              const firstMove = page.locator("button[aria-label*='Move 1']").first();
              if (await firstMove.isVisible() && (await firstMove.isEnabled())) {
                await page.keyboard.press("Enter");
              } else {
                const anyEnabledMove = page.locator("button[aria-label*='Move ']:not([disabled])").first();
                if (await anyEnabledMove.isVisible()) {
                  await anyEnabledMove.click();
                }
              }
            }
          }
        }
        await page.waitForTimeout(75);
      }

      await expect(page.getByText(/VICTORY!|DEFEAT!|DRAW MATCH!/i)).toBeVisible({ timeout: 15000 });
      await expect(page.getByRole("button", { name: /RETRY CHALLENGE/i })).toBeVisible();

      await context.close();
    });
  }
});
