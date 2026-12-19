import { expect, type Locator } from '@playwright/test';

/**
 * Opens a drop-down choice and picks one of its options.
 *
 * @param select - The closed box, found by its name or test id.
 * @param label - The option's whole text.
 */
export async function pickOption(select: Locator, label: string): Promise<void> {
  await select.click();
  await select.page().getByRole('option', { name: label, exact: true }).click();
  await expectChosen(select, label);
}

/**
 * Asserts which option a drop-down choice is on, by the whole text of its closed box.
 *
 * @param select - The closed box, found by its name or test id.
 * @param label - The option's text, or a pattern for one that changes.
 */
export async function expectChosen(select: Locator, label: string | RegExp): Promise<void> {
  await expect(select).toHaveRole('combobox');
  await expect(select).toHaveText(label);
}

/**
 * Lists what a drop-down choice offers, and closes it again.
 *
 * @param select - The closed box, found by its name or test id.
 * @returns The options' texts, in order.
 */
export async function optionLabels(select: Locator): Promise<string[]> {
  await select.click();
  const options = select.page().getByRole('option');
  await expect(options.first()).toBeVisible();
  const labels = await options.allTextContents();
  await select.page().keyboard.press('Escape');
  await expect(options).toHaveCount(0);
  return labels;
}
