import { test, expect } from "@playwright/test";

test.describe("Landing page", () => {
  test("PRESS START goes to the game without reloading", async ({ page }) => {
    await page.goto("/?animSpeed=0");
    await page.evaluate(() => ((window as unknown as { marker: boolean }).marker = true));

    await expect(page.getByRole("heading", { name: "Pokédex Battle Simulator" })).toBeVisible();
    await expect(page.getByText(/Not affiliated with Nintendo/)).toBeVisible();
    await page.getByRole("button", { name: "PRESS START" }).click();

    await expect(page).toHaveURL(/\/play\?animSpeed=0$/);
    await expect(page.getByText("POKÉMON GEN 1")).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { marker: boolean }).marker)).toBe(true);
  });

  test("Enter starts the game", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("button", { name: "PRESS START" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/play$/);
    await expect(page.getByText("POKÉMON GEN 1")).toBeVisible();
  });

  test("reduced motion skips the warp", async ({ browser, baseURL }) => {
    const context = await browser.newContext({ reducedMotion: "reduce", baseURL });
    const page = await context.newPage();
    await page.goto("/");
    await page.getByRole("button", { name: "PRESS START" }).click();
    await expect(page.locator(".landing-flash")).toHaveCount(0);
    await expect(page).toHaveURL(/\/play$/, { timeout: 1200 });
    await context.close();
  });

  test("a saved battle session bypasses the landing page", async ({ page }) => {
    await page.addInitScript(() => {
      sessionStorage.setItem(
        "pokemon_battle_session",
        JSON.stringify({ roomCode: "ABCDEF", playerSide: "p1", sessionToken: "test-token" })
      );
    });
    await page.goto("/");
    await expect(page).toHaveURL(/\/play$/);
    await expect(page.getByRole("button", { name: "PRESS START" })).toHaveCount(0);
  });

  test("still works when the 3D scene cannot load", async ({ page }) => {
    await page.route(/InfiniteScene/, (route) => route.abort());
    await page.goto("/");
    await expect(page.getByTestId("landing-static")).toBeVisible();
    await page.getByRole("button", { name: "PRESS START" }).click();
    await expect(page).toHaveURL(/\/play$/);
  });
});
