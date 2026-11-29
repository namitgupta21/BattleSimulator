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
      await expect(page.getByRole("button", { name: /▶ START BATTLE/i })).toBeEnabled({ timeout: 10000 });

      // Start battle with Enter
      await page.keyboard.press("Enter");
      await expect(page.getByText(/TURN 1/i)).toBeVisible({ timeout: 10000 });

      // Play turns via Enter / smart move choice until Result screen (avoids 0x Electric moves vs Brock's Rock/Ground)
      for (let step = 0; step < 260; step++) {
        const isResult = await page.getByText(/VICTORY!|DEFEAT!|DRAW MATCH!/i).isVisible();
        if (isResult) break;

        const isWaiting = await page.getByText(/Waiting for opponent/i).isVisible();
        if (!isWaiting) {
          const skipBtn = page.getByRole("button", { name: /Skip remaining turn dialogue/i });
          if (await skipBtn.isVisible()) {
            await skipBtn.click();
          } else {
            const diag = page.locator("div[role='region']");
            if (await diag.isVisible()) {
              await page.keyboard.press("Enter");
            } else {
              const switchMenu = page.getByTestId("switch-menu");
              if (await switchMenu.isVisible()) {
                await page.keyboard.press("Enter");
              } else {
                const enabledMoves = page.locator("button[aria-label^='Move ']:not([disabled])");
                const count = await enabledMoves.count();
                if (count > 0) {
                  let targetIdx = 0;
                  let bestPriority = -1;
                  for (let m = 0; m < count; m++) {
                    const label = (await enabledMoves.nth(m).getAttribute("aria-label")) || "";
                    // Skip Electric vs Brock (Ground/Rock = 0x) and prefer effective / neutral damaging types
                    let prio = 2;
                    if (/\b(Water|Grass|Fighting|Ground|Ice) type\b/i.test(label)) prio = 5;
                    else if (/\b(Psychic|Dragon|Ghost|Bug) type\b/i.test(label)) prio = 3;
                    else if (/\bElectric type\b/i.test(label)) prio = 0;
                    if (prio > bestPriority) {
                      bestPriority = prio;
                      targetIdx = m;
                    }
                  }
                  if (targetIdx === 0) {
                    await page.keyboard.press("Enter");
                  } else {
                    await enabledMoves.nth(targetIdx).click();
                  }
                }
              }
            }
          }
        }
        await page.waitForTimeout(40);
      }

      await expect(page.getByText(/VICTORY!|DEFEAT!|DRAW MATCH!/i)).toBeVisible({ timeout: 15000 });
      await expect(page.getByRole("button", { name: /RETRY CHALLENGE/i })).toBeVisible();

      await context.close();
    });
  }
});
