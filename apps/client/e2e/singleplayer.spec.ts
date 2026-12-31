import { test, expect } from "@playwright/test";

const NON_DAMAGING_MOVES = new Set([
  "growl", "tail whip", "leer", "defense curl", "harden", "withdraw",
  "screech", "sand attack", "smokescreen", "flash", "double team", "minimize",
  "focus energy", "growth", "swords dance", "meditate", "sharpen", "amnesia",
  "agility", "barrier", "recover", "softboiled", "rest", "thunder wave",
  "stun spore", "glare", "sleep powder", "hypnosis", "sing", "lovely kiss",
  "poison powder", "toxic", "confuse ray", "supersonic", "roar", "whirlwind",
  "teleport", "splash", "disable", "mist", "haze", "light screen", "reflect",
  "mimic", "metronome", "substitute", "leech seed", "transform", "conversion",
]);

function scoreBrockMoveLabel(ariaLabel: string): number {
  const match = ariaLabel.match(/^Move \d+:\s*([^,]+),\s*([A-Za-z]+) type/i);
  const moveName = (match?.[1] ?? "").trim().toLowerCase().replace(/-/g, " ");
  const moveType = (match?.[2] ?? "").trim().toLowerCase();

  if (NON_DAMAGING_MOVES.has(moveName)) return -10;
  if (moveType === "electric") return -1; // Rock/Ground immune
  if (["water", "grass", "fighting", "ground", "ice"].includes(moveType)) return 6;
  if (["psychic", "dragon", "ghost", "bug"].includes(moveType)) return 4;
  return 2;
}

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

      await page.goto("/play?animSpeed=0");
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

      // Play turns via Enter / status-filtered move choice until Result screen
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
                const validSlot = switchMenu.locator("button:not([disabled])").first();
                if (await validSlot.isVisible()) {
                  await validSlot.click();
                } else {
                  await page.keyboard.press("Enter");
                }
              } else {
                const enabledMoves = page.locator("button[aria-label^='Move ']:not([disabled])");
                const count = await enabledMoves.count();
                if (count > 0) {
                  let targetIdx = 0;
                  let bestPriority = -999;
                  for (let m = 0; m < count; m++) {
                    const label = (await enabledMoves.nth(m).getAttribute("aria-label")) || "";
                    const prio = scoreBrockMoveLabel(label);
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

      const endedVisible = await page.getByText(/VICTORY!|DEFEAT!|DRAW MATCH!/i).isVisible();
      if (!endedVisible) {
        const moveDebug = await page.locator("button[aria-label^='Move ']").allInnerTexts();
        const bodySnippet = (await page.locator("body").innerText()).slice(0, 500);
        throw new Error(`Battle did not conclude after loop. Moves=${JSON.stringify(moveDebug)} Body=${bodySnippet}`);
      }

      await expect(page.getByText(/VICTORY!|DEFEAT!|DRAW MATCH!/i)).toBeVisible({ timeout: 10000 });
      await expect(page.getByRole("button", { name: /RETRY CHALLENGE/i })).toBeVisible();

      await context.close();
    });
  }
});
