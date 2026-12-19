import { test, expect, type Locator, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { loadSqlJs } from '../../src/db/sqlite';
import { DistanceUnit } from '../../src/db/constants';
import { damageTableRootPage } from '../helpers/corrupt';

/**
 * The journeys that matter most for a local-first app: log a set and have it survive a reload,
 * restore a FitNotes backup, and export one.
 */

const FIXTURE = join(process.cwd(), 'tests/fixtures/generated/sample.fitnotes');

test.beforeAll(() => {
  execFileSync('npx', ['tsx', 'scripts/make-fixture.ts', FIXTURE], { stdio: 'inherit' });
});

async function openApp(page: Page) {
  await page.goto('/');
  await expect(page.getByText('Start New Workout').first()).toBeVisible({ timeout: 30_000 });
}

async function restoreFixture(page: Page) {
  await page.goto('/#/settings');
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Restore Backup…' }).click();
  await (await chooser).setFiles(FIXTURE);
  await page.getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(page.getByText('Backup restored')).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'OK' }).click();
}

/** Horizontal touch swipe starting at the middle of `target` (Home reads touches[0] / changedTouches[0]). */
async function swipe(target: Locator, dx: number) {
  const box = await target.boundingBox();
  if (!box) throw new Error('swipe target not laid out');
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const start = { identifier: 1, clientX: x, clientY: y };
  const end = { identifier: 1, clientX: x + dx, clientY: y };
  await target.dispatchEvent('touchstart', { touches: [start], changedTouches: [start] });
  await target.dispatchEvent('touchend', { touches: [], changedTouches: [end] });
}

test('logs a set and keeps it after a reload', async ({ page }) => {
  await openApp(page);
  await page.getByRole('button', { name: 'Start New Workout' }).click();
  await page.getByRole('button', { name: 'Chest' }).click();
  await page.getByRole('button', { name: 'Flat Barbell Bench Press' }).first().click();
  await expect(page.getByRole('tab', { name: 'Track' })).toBeVisible();
  await page.getByRole('textbox', { name: /^Weight/ }).fill('100');
  await page.getByRole('textbox', { name: 'Reps', exact: true }).fill('5');
  await page.getByTestId('save-set').click();
  await expect(
    page.getByTestId('set-list').getByRole('button', { name: 'Set 1: 100 kg × 5 reps' }),
  ).toBeVisible();
  // The trophy shows because it is the first (record) set.
  await expect(page.getByRole('button', { name: 'Personal record' })).toBeVisible();
  // Wait for the debounced persist, then reload.
  await page.waitForTimeout(1200);
  await page.reload();
  await expect(
    page.getByTestId('set-list').getByRole('button', { name: 'Set 1: 100 kg × 5 reps' }),
  ).toBeVisible({ timeout: 30_000 });
  // Home screen shows the exercise.
  await page.getByRole('button', { name: 'Navigation panel' }).click();
  await page.getByRole('button', { name: 'Home' }).click();
  await expect(page.getByRole('button', { name: 'Flat Barbell Bench Press 100 kg × 5 reps' })).toBeVisible();
  await expect(page.getByText('1 exercise · 1 set')).toBeVisible();
});

test('accepts a decimal comma, as typed on a comma-region decimal keypad', async ({ page }) => {
  await openApp(page);
  await page.getByRole('button', { name: 'Start New Workout' }).click();
  await page.getByRole('button', { name: 'Chest' }).click();
  await page.getByRole('button', { name: 'Flat Barbell Bench Press' }).first().click();
  const weight = page.getByRole('textbox', { name: /^Weight/ });
  await weight.fill('82,5');
  await page.getByRole('textbox', { name: 'Reps', exact: true }).fill('5');
  await page.getByTestId('save-set').click();
  await expect(
    page.getByTestId('set-list').getByRole('button', { name: 'Set 1: 82.5 kg × 5 reps' }),
  ).toBeVisible();
  // The +/- buttons step from the typed value instead of from 0.
  await weight.fill('82,5');
  await page.getByRole('button', { name: /^Increase Weight/ }).click();
  await expect(weight).toHaveValue('85');
});

test('logs a cardio set in metres with the hh / mm / ss time boxes', async ({ page }) => {
  await openApp(page);
  await page.getByRole('button', { name: 'Start New Workout' }).click();
  await page.getByRole('button', { name: 'Cardio' }).click();
  await page.getByRole('button', { name: 'Cycling' }).first().click();
  await expect(page.getByRole('tab', { name: 'Track' })).toBeVisible();
  // Metres by default, as in FitNotes; the time boxes take digits only (phone keypads have no colon).
  await expect(page.getByLabel('Distance unit')).toHaveValue('2');
  await page.getByRole('textbox', { name: 'Distance', exact: true }).fill('5000');
  await page.getByRole('textbox', { name: 'Minutes' }).fill('25');
  await page.getByRole('textbox', { name: 'Seconds' }).fill('30');
  await page.getByTestId('save-set').click();
  const row = page.getByTestId('set-list').getByRole('button', { name: 'Set 1: 5000 m × 25:30' });
  await expect(row).toBeVisible();
  // Selecting the set fills the boxes back in.
  await row.click();
  await expect(page.getByRole('textbox', { name: 'Hours' })).toHaveValue('');
  await expect(page.getByRole('textbox', { name: 'Minutes' })).toHaveValue('25');
  await expect(page.getByRole('textbox', { name: 'Seconds' })).toHaveValue('30');
  // The History set dialog shows speed and pace per km, not per metre.
  await page.getByRole('tab', { name: 'History' }).click();
  await page.getByRole('button', { name: 'Set 1: 5000 m × 25:30' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('11.76 km/h')).toBeVisible();
  await expect(dialog.getByText('5:06 /km')).toBeVisible();
});

test('reports a backup file the browser cannot read and stays usable', async ({ page }) => {
  await openApp(page);
  await page.goto('/#/settings');
  // iOS Safari fails to read a cloud file that is not on the device yet: make every read fail.
  await page.evaluate(() => {
    File.prototype.arrayBuffer = () =>
      Promise.reject(new DOMException('The requested file could not be read', 'NotReadableError'));
  });
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Restore Backup…' }).click();
  await (await chooser).setFiles(FIXTURE);
  await expect(page.getByRole('status')).toContainText('Could not read "sample.fitnotes"');
  await expect(page.getByRole('button', { name: 'Restore', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Restore Backup…' })).toBeEnabled();
});

test('reorders sets on the Track tab with press-and-hold drag', async ({ page }) => {
  await openApp(page);
  await page.getByRole('button', { name: 'Start New Workout' }).click();
  await page.getByRole('button', { name: 'Chest' }).click();
  await page.getByRole('button', { name: 'Flat Barbell Bench Press' }).first().click();
  const weight = page.getByRole('textbox', { name: /^Weight/ });
  const reps = page.getByRole('textbox', { name: 'Reps', exact: true });
  await weight.fill('100');
  await reps.fill('5');
  await page.getByTestId('save-set').click();
  await weight.fill('80');
  await reps.fill('8');
  await page.getByTestId('save-set').click();
  const list = page.getByTestId('set-list');
  await expect(list.getByRole('button', { name: 'Set 2: 80 kg × 8 reps' })).toBeVisible();
  // Hold the second set, then drag it over the first and release.
  const from = await list.getByRole('button', { name: 'Set 2: 80 kg × 8 reps' }).boundingBox();
  const to = await list.getByRole('button', { name: 'Set 1: 100 kg × 5 reps' }).boundingBox();
  if (!from || !to) throw new Error('set rows not laid out');
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(600);
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 6 });
  await page.mouse.up();
  await expect(list.getByRole('button', { name: 'Set 1: 80 kg × 8 reps' })).toBeVisible();
  await expect(list.getByRole('button', { name: 'Set 2: 100 kg × 5 reps' })).toBeVisible();
  // The release did not also select the dragged set.
  await expect(page.getByTestId('save-set')).toBeVisible();
  // The arrows keep the moved set selected, so it can be moved again without re-tapping it.
  await list.getByRole('button', { name: 'Set 1: 80 kg × 8 reps' }).click();
  await page.getByRole('button', { name: 'Move set down' }).click();
  await expect(list.getByRole('button', { name: 'Set 2: 80 kg × 8 reps' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.getByRole('button', { name: 'Move set up' })).toBeEnabled();

  // Releasing outside the list before the hold completes (moving <8 px across its edge) must not
  // activate a stuck drag state.
  const listBox = await list.boundingBox();
  if (!listBox) throw new Error('set list not laid out');
  await page.mouse.move(listBox.x + listBox.width / 2, listBox.y + 2);
  await page.mouse.down();
  await page.mouse.move(listBox.x + listBox.width / 2, listBox.y - 3);
  await page.mouse.up();
  await page.waitForTimeout(600);
  await expect(list).not.toHaveClass(/list--dragging/);

  // Even if pointer capture is unavailable, releasing outside the list still ends an active drag.
  await page.evaluate(() => {
    const orig = Element.prototype.setPointerCapture;
    (window as unknown as { restoreCapture: () => void }).restoreCapture = () => {
      Element.prototype.setPointerCapture = orig;
    };
    Element.prototype.setPointerCapture = () => {
      throw new DOMException('capture unavailable', 'InvalidStateError');
    };
  });
  const rowBox = await list.getByRole('button', { name: 'Set 2: 80 kg × 8 reps' }).boundingBox();
  if (!rowBox) throw new Error('set row not laid out');
  await page.mouse.move(rowBox.x + rowBox.width / 2, rowBox.y + rowBox.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(600);
  await expect(list).toHaveClass(/list--dragging/);
  await page.mouse.move(10, 10);
  await page.mouse.up();
  await expect(list).not.toHaveClass(/list--dragging/);
  await page.evaluate(() => (window as unknown as { restoreCapture: () => void }).restoreCapture());
});

test('Home LongPressCard cancels on scroll movement and LineChart disconnects ResizeObserver on unmount', async ({
  page,
}) => {
  await openApp(page);
  await restoreFixture(page);
  await page.goto('/#/workout/2026-09-01');
  const card = page.locator('.exercise-card').first();
  await expect(card).toBeVisible();
  const box = await card.boundingBox();
  if (!box) throw new Error('exercise card not laid out');
  // Moving >8 px inside the card cancels the hold so slow scrolling does not trigger selection mode.
  await page.mouse.move(box.x + box.width / 2, box.y + 12);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + 36, { steps: 4 });
  await page.waitForTimeout(600);
  await expect(page.getByText('1 selected')).toHaveCount(0);
  // Release outside the card so the synthetic mouse sequence does not click-navigate.
  await page.mouse.move(10, 10);
  await page.mouse.up();
  // Holding still still enters selection mode.
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(600);
  await page.mouse.up();
  await expect(page.getByText('1 selected')).toBeVisible();
  await page.getByRole('button', { name: 'Cancel selection' }).click();

  // Opening and leaving the Graph tab disconnects LineChart's ResizeObserver.
  await card.click();
  await page.evaluate(() => {
    const w = window as unknown as { roStats: { observed: number; disconnected: number } };
    w.roStats = { observed: 0, disconnected: 0 };
    const origObserve = ResizeObserver.prototype.observe;
    const origDisconnect = ResizeObserver.prototype.disconnect;
    ResizeObserver.prototype.observe = function (...args) {
      w.roStats.observed++;
      return origObserve.apply(this, args);
    };
    ResizeObserver.prototype.disconnect = function () {
      w.roStats.disconnected++;
      return origDisconnect.call(this);
    };
  });
  await page.getByRole('tab', { name: 'Graph' }).click();
  await expect(page.locator('.chart__svg')).toBeVisible();
  const whileOpen = await page.evaluate(
    () => (window as unknown as { roStats: { observed: number; disconnected: number } }).roStats,
  );
  expect(whileOpen.observed).toBeGreaterThan(0);
  await page.getByRole('tab', { name: 'Track' }).click();
  await expect(page.locator('.chart__svg')).toHaveCount(0);
  const afterClose = await page.evaluate(
    () => (window as unknown as { roStats: { observed: number; disconnected: number } }).roStats,
  );
  expect(afterClose.disconnected).toBeGreaterThanOrEqual(afterClose.observed);
});

test('1RM Calculator opens from the History and Graph tabs and stays closed afterwards', async ({ page }) => {
  await openApp(page);
  await page.getByRole('button', { name: 'Start New Workout' }).click();
  await page.getByRole('button', { name: 'Chest' }).click();
  await page.getByRole('button', { name: 'Flat Barbell Bench Press' }).first().click();
  await page.getByRole('textbox', { name: /^Weight/ }).fill('100');
  await page.getByRole('textbox', { name: 'Reps', exact: true }).fill('5');
  await page.getByTestId('save-set').click();
  const dialog = page.getByRole('dialog');
  for (const tab of ['History', 'Graph'] as const) {
    await page.getByRole('tab', { name: tab }).click();
    await page.getByRole('button', { name: 'More options' }).first().click();
    await page.getByRole('menuitem', { name: '1RM Calculator' }).click();
    await expect(dialog.getByText('1RM Calculator')).toBeVisible();
    await expect(dialog.getByText('112.5 kg')).toBeVisible();
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toHaveCount(0);
  }
  await page.getByRole('tab', { name: 'History' }).click();
  await page.getByRole('tab', { name: 'Track' }).click();
  await expect(dialog).toHaveCount(0);
});

test('creates a superset group from the Training screen', async ({ page }) => {
  await openApp(page);
  await page.getByRole('button', { name: 'Start New Workout' }).click();
  await page.getByRole('button', { name: 'Chest' }).click();
  await page.getByRole('button', { name: 'Flat Barbell Bench Press' }).first().click();
  await expect(page.getByRole('tab', { name: 'Track' })).toBeVisible();
  // Before any set is logged on this date, Add To Group refuses to create an orphan group.
  await page.getByRole('button', { name: 'Navigation panel' }).click();
  await page.getByRole('button', { name: 'Add To Group' }).click();
  await expect(page.getByRole('status')).toHaveText('Log a set first to add this exercise to a group');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  // A logged set makes the exercise part of today's workout, and so of the group's exercise list.
  await page.getByRole('textbox', { name: /^Weight/ }).fill('100');
  await page.getByRole('textbox', { name: 'Reps', exact: true }).fill('5');
  await page.getByTestId('save-set').click();
  await page.getByRole('button', { name: 'Navigation panel' }).click();
  await page.getByRole('button', { name: 'Add To Group' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('No groups in this workout yet')).toBeVisible();
  await dialog.getByRole('button', { name: 'New Group' }).click();
  // The editor replaces the list, and the list comes back with the new group after Save.
  await expect(dialog.getByLabel('Name')).toHaveValue('Group 1');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByText('Group 1')).toBeVisible();
  await expect(dialog.getByText('Flat Barbell Bench Press')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Edit group' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('button', { name: 'Navigation panel' }).click();
  await expect(page.getByRole('button', { name: 'Edit Group' })).toBeVisible();
});

test('creates a superset group in the routine editor', async ({ page }) => {
  await openApp(page);
  await page.goto('/#/routine/new');
  await page.getByLabel('Name').fill('Push Pull');
  await page.getByRole('button', { name: 'Save' }).last().click();
  await expect(page.getByText('Edit mode')).toBeVisible();
  await page.getByPlaceholder('Day name (e.g. Push, Monday…)').fill('Push');
  await page.getByRole('button', { name: 'Create day' }).click();
  await page.getByRole('button', { name: 'Add exercise to day' }).click();
  await page.getByRole('button', { name: 'Chest' }).click();
  await page.getByRole('button', { name: 'Flat Barbell Bench Press' }).first().click();
  // Back in the editor: skip the predefined-sets dialog the picker opened.
  await page.getByRole('dialog').getByRole('button', { name: 'Skip' }).click();
  await page.getByRole('button', { name: /^Flat Barbell Bench Press/ }).click();
  await page.getByRole('menuitem', { name: 'Add To Group' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'New Group' }).click();
  // Closing the list by code must not close the whole group dialog with it.
  await expect(dialog.getByLabel('Name')).toHaveValue('Group 1');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByText('Group 1')).toBeVisible();
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  // A second day in the routine starts its own numbering at Group 1, not Group 2.
  await page.getByPlaceholder('Day name (e.g. Push, Monday…)').fill('Pull');
  await page.getByRole('button', { name: 'Create day' }).click();
  await page.getByRole('button', { name: 'Add exercise to day' }).last().click();
  await page.getByRole('button', { name: 'Legs' }).click();
  await page.getByRole('button', { name: 'Barbell Squat' }).first().click();
  await page.getByRole('dialog').getByRole('button', { name: 'Skip' }).click();
  await page.getByRole('button', { name: /^Barbell Squat/ }).click();
  await page.getByRole('menuitem', { name: 'Add To Group' }).click();
  await dialog.getByRole('button', { name: 'New Group' }).click();
  await expect(dialog.getByLabel('Name')).toHaveValue('Group 1');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('a swipe inside a Home dialog does not change the day it writes to', async ({ page }) => {
  await openApp(page);
  await restoreFixture(page);
  await page.goto('/#/workout/2026-09-08');
  await expect(page.getByText('Deload next week')).toBeVisible();
  await page.getByRole('button', { name: 'More options' }).click();
  await page.getByRole('menuitem', { name: 'Comment Workout' }).click();
  const comment = page.getByRole('dialog').getByRole('textbox');
  await expect(comment).toHaveValue('Deload next week');
  // A thumb dragging sideways over the text must not move the page to the next day.
  await swipe(comment, -120);
  await expect(page).toHaveURL(/#\/workout\/2026-09-08$/);
  await comment.fill('Deload next week, felt strong');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Deload next week, felt strong')).toBeVisible();
  // The 9th (no workout) did not receive the comment.
  await page.goto('/#/workout/2026-09-09');
  await expect(page.getByText('No workout')).toBeVisible();
  await expect(page.getByText('Deload next week, felt strong')).toHaveCount(0);
  // Move Workout: a swipe inside the date picker does not change the workout being moved.
  await page.goto('/#/workout/2026-09-08');
  await page.getByRole('button', { name: 'More options' }).click();
  await page.getByRole('menuitem', { name: 'Move Workout' }).click();
  await swipe(page.getByRole('dialog'), -120);
  await expect(page).toHaveURL(/#\/workout\/2026-09-08$/);
  await page.getByRole('button', { name: 'Cancel' }).click();
  // A swipe on the page itself still changes the day.
  await swipe(page.getByText('Deload next week, felt strong'), -120);
  await expect(page).toHaveURL(/#\/workout\/2026-09-09$/);
});

test('Exercise Overview history is read-only and never copies into the viewed day', async ({ page }) => {
  await openApp(page);
  await restoreFixture(page);
  // The overview is reached from a workout popup; its date is the day looked at, not a workout being tracked.
  await page.goto('/#/calendar?date=2026-09-08');
  await page.getByRole('button', { name: '2026-09-08' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Flat Barbell Bench Press' }).click();
  await expect(page).toHaveURL(/#\/exercise\/\d+\/overview\?date=2026-09-08$/);
  const dialog = page.getByRole('dialog');
  // A set of an older workout: quick stats open, but nothing can be edited or copied.
  await page.getByRole('button', { name: 'Set 1: 60 kg × 10 reps' }).click();
  await expect(dialog.getByText('Estimated 1RM')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Copy Set' })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Edit Set' })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toHaveCount(0);
  // The day popup keeps View Workout only.
  await page.getByRole('button', { name: /1 September 2026/ }).click();
  await expect(dialog.getByRole('button', { name: 'View Workout' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Copy Sets' })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Edit Sets' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  // The viewed workout is untouched.
  await page.goto('/#/workout/2026-09-08');
  await expect(page.getByText('2 exercises · 3 sets')).toBeVisible();
});

test('navigating between exercises on Graph resets graph type and selection cleanly', async ({ page }) => {
  await openApp(page);
  await restoreFixture(page);
  await page.goto('/#/calendar?date=2026-09-04');
  await page.getByRole('button', { name: '2026-09-04' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Flat Barbell Bench Press' }).click();
  await page.getByRole('tab', { name: 'Graph' }).click();
  const graphSelect = page.getByRole('combobox', { name: 'Graph type' });
  await expect(graphSelect).toHaveValue('0');
  // Select the 4 Sep 2026 point and jump to Cycling via View Workout.
  await page.getByRole('button', { name: 'Next point' }).click();
  await page.getByRole('button', { name: 'Next point' }).click();
  await page.getByRole('button', { name: /4 September 2026/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Cycling' }).click();
  await page.getByRole('tab', { name: 'Graph' }).click();
  await expect(graphSelect).toHaveValue('7');
  await page.getByRole('button', { name: 'Next point' }).click();
  await expect(page.getByText('12 km', { exact: true })).toBeVisible();
  // Browser Back returns straight to Bench Press on ?tab=graph: GraphTab must remount with Estimated 1RM.
  await page.goBack();
  await expect(page.getByText('Flat Barbell Bench Press')).toBeVisible();
  await expect(graphSelect).toHaveValue('0');
  await expect(page.getByText(/Tap a point for details/)).toBeVisible();
  await page.getByRole('button', { name: 'Next point' }).click();
  await expect(page.getByText('90 kg', { exact: true })).toBeVisible();
});

test('a body measurement record refuses a blank value instead of saving 0', async ({ page }) => {
  await openApp(page);
  await page.goto('/#/body');
  await page.getByRole('button', { name: 'Bodyweight' }).click();
  const dialog = page.getByRole('dialog');
  const value = dialog.getByRole('textbox', { name: /^Value/ });
  await expect(value).toHaveValue('');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('status')).toHaveText('Enter a value');
  await expect(dialog).toBeVisible();
  await value.fill('   ');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('button', { name: /Bodyweight/ })).toContainText('Not recorded yet');
  // A typed 0 is a value like any other.
  await page.getByRole('button', { name: 'Bodyweight' }).click();
  await value.fill('0');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('0 kg')).toBeVisible();
});

test('resetting a measurement takes a rollback snapshot first', async ({ page }) => {
  await openApp(page);
  await page.goto('/#/body');
  await page.getByRole('button', { name: 'Bodyweight' }).click();
  await page
    .getByRole('dialog')
    .getByRole('textbox', { name: /^Value/ })
    .fill('80');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('80 kg')).toBeVisible();
  await page.goto('/#/body/measurement/1');
  await expect(page.getByText('Edit Measurement')).toBeVisible();
  await page.getByRole('button', { name: 'Reset (delete all values)' }).click();
  await expect(page.getByText(/a rollback snapshot is taken first/)).toBeVisible();
  await page.getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('Reset Bodyweight');
  await page.goto('/#/body');
  await expect(page.getByRole('button', { name: /Bodyweight/ })).toContainText('Not recorded yet');
  await page.goto('/#/settings');
  await expect(page.getByText(/Before resetting measurement "Bodyweight"/)).toBeVisible();
});

/** Open the exercise editor for the fixture's bench press from the Exercise List. */
async function editBenchPress(page: Page) {
  await page.goto('/#/exercises?date=2026-09-08');
  await page.getByRole('button', { name: 'Chest' }).click();
  const row = page.locator('.list__item', {
    has: page.getByText('Flat Barbell Bench Press', { exact: true }),
  });
  await row.first().getByRole('button', { name: 'More options' }).click();
  await page.getByRole('menuitem', { name: 'Edit' }).click();
  await expect(page.getByText('Edit Exercise')).toBeVisible();
}

test('changing an exercise type takes a rollback snapshot that brings the cleared values back', async ({
  page,
}) => {
  await openApp(page);
  await restoreFixture(page);
  await editBenchPress(page);
  await page.getByLabel('Type').selectOption({ label: 'Reps Only' });
  await expect(page.getByText(/a rollback snapshot is taken first/)).toBeVisible();
  await page.getByRole('button', { name: 'Save' }).last().click();
  await expect(page.getByRole('status')).toHaveText('Exercise updated');
  // The weights are gone from the history, as in FitNotes.
  await page.goto('/#/workout/2026-09-08');
  await expect(page.getByRole('button', { name: 'Flat Barbell Bench Press 5 reps' })).toBeVisible();
  // The snapshot written first is offered for rollback and restores them.
  await page.goto('/#/settings');
  const snapshot = page.locator('.row', {
    hasText: 'Before changing type of exercise "Flat Barbell Bench Press"',
  });
  await snapshot.getByRole('button', { name: 'Restore' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Restore' }).click();
  await expect(page.getByRole('status')).toHaveText('Snapshot restored');
  await page.goto('/#/workout/2026-09-08');
  await expect(page.getByRole('button', { name: 'Flat Barbell Bench Press 85 kg × 5 reps' })).toBeVisible();
});

test('a type change saved together with a unit change takes the snapshot too', async ({ page }) => {
  await openApp(page);
  await restoreFixture(page);
  await editBenchPress(page);
  await page.getByLabel('Type').selectOption({ label: 'Weight Only' });
  await page.getByLabel('Weight Unit').selectOption({ label: 'Imperial (lbs)' });
  await page.getByRole('button', { name: 'Save' }).last().click();
  await page.getByRole('button', { name: 'Just change unit' }).click();
  await expect(page.getByRole('status')).toHaveText('Exercise updated');
  await page.goto('/#/workout/2026-09-08');
  await expect(page.getByRole('button', { name: 'Flat Barbell Bench Press 85 lbs' })).toBeVisible();
  await page.goto('/#/settings');
  await expect(page.getByText(/Before changing type of exercise "Flat Barbell Bench Press"/)).toBeVisible();
});

test('skipping predefined sets keeps the exercise and editing offers Cancel only', async ({ page }) => {
  await openApp(page);
  await page.goto('/#/routine/new');
  await page.getByLabel('Name').fill('PPL');
  await page.getByRole('button', { name: 'Save' }).last().click();
  await expect(page.getByText('Edit mode')).toBeVisible();
  await page.getByPlaceholder(/Day name/).fill('Push');
  await page.getByRole('button', { name: 'Create day' }).click();
  await page.getByRole('button', { name: 'Add exercise to day' }).click();
  await page.getByRole('button', { name: 'Chest' }).click();
  await page.getByRole('button', { name: 'Flat Barbell Bench Press' }).first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText(/Predefined sets · Flat Barbell Bench Press/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Skip' }).click();
  await expect(page.getByText('No predefined sets')).toBeVisible();
  // Give the exercise a set, then open the editor again: Skip is gone and Cancel keeps the set.
  await page.getByRole('button', { name: /^Flat Barbell Bench Press/ }).click();
  await page.getByRole('menuitem', { name: 'Edit Predefined Sets' }).click();
  await expect(dialog.getByRole('button', { name: 'Skip' })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Add Set' }).click();
  await dialog.getByRole('textbox', { name: 'Weight' }).fill('60');
  await dialog.getByRole('textbox', { name: 'Reps' }).fill('8');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('60 kg × 8 reps')).toBeVisible();
  await page.getByRole('button', { name: /^Flat Barbell Bench Press/ }).click();
  await page.getByRole('menuitem', { name: 'Edit Predefined Sets' }).click();
  await expect(dialog.getByRole('button', { name: 'Skip' })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByText('60 kg × 8 reps')).toBeVisible();
});

test('graph y-axis shows time ticks as minutes:seconds', async ({ page }) => {
  await openApp(page);
  await page.getByRole('button', { name: 'Start New Workout' }).click();
  await page.getByRole('button', { name: 'Cardio' }).click();
  await page.getByRole('button', { name: 'Cycling' }).first().click();
  await page.getByRole('textbox', { name: 'Distance', exact: true }).fill('5000');
  await page.getByRole('textbox', { name: 'Minutes' }).fill('25');
  await page.getByRole('textbox', { name: 'Seconds' }).fill('30');
  await page.getByTestId('save-set').click();
  await expect(
    page.getByTestId('set-list').getByRole('button', { name: 'Set 1: 5000 m × 25:30' }),
  ).toBeVisible();
  await page.getByRole('tab', { name: 'Graph' }).click();
  await page.getByLabel('Graph type').selectOption({ label: 'Max Time' });
  // Several distinct m:ss labels, not a column of "1" (the x labels share the class, hence the regex).
  const timeTicks = page.locator('text.chart__tick').filter({ hasText: /^\d+:\d\d$/ });
  await expect.poll(() => timeTicks.count()).toBeGreaterThanOrEqual(5);
  const labels = await timeTicks.allTextContents();
  expect(new Set(labels).size).toBe(labels.length);
  // The point details keep their unit-bearing format.
  await page.getByRole('button', { name: 'Next point' }).click();
  await expect(page.locator('.point-details__value')).toHaveText('25:30');
});

test('a measurement goal typed with a unit change is saved as typed', async ({ page }) => {
  await openApp(page);
  await page.goto('/#/body');
  const editor = async () => {
    await page.goto('/#/body/measurement/1');
    await expect(page.getByText('Edit Measurement')).toBeVisible();
  };
  await editor();
  await page.getByRole('combobox').first().selectOption({ label: 'Pounds (lbs)' });
  await page.getByLabel('Goal').selectOption({ label: 'Specific value' });
  await page.getByLabel('Target value (lbs)').fill('170');
  // No recorded values and a typed goal: nothing to convert, so no Change unit dialog.
  await page.getByRole('button', { name: 'Save' }).first().click();
  await expect(page.getByRole('button', { name: /Bodyweight/ })).toBeVisible();
  await editor();
  await expect(page.getByLabel('Target value (lbs)')).toHaveValue('170');
  // A recorded value makes the dialog appear; Convert values must still keep the typed goal.
  await page.goto('/#/body');
  await page.getByRole('button', { name: /Bodyweight/ }).click();
  await page
    .getByRole('dialog')
    .getByRole('textbox', { name: /^Value/ })
    .fill('176');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('176 lbs')).toBeVisible();
  await editor();
  await page.getByRole('combobox').first().selectOption({ label: 'Kilograms (kgs)' });
  await page.getByLabel('Target value (kgs)').fill('77');
  await page.getByRole('button', { name: 'Save' }).first().click();
  await page.getByRole('button', { name: 'Convert values' }).click();
  await expect(page.getByRole('button', { name: /Bodyweight/ })).toContainText('79.83 kgs');
  await editor();
  await expect(page.getByLabel('Target value (kgs)')).toHaveValue('77');
  // Left untouched, the goal converts with the values.
  await page.getByRole('combobox').first().selectOption({ label: 'Pounds (lbs)' });
  await page.getByRole('button', { name: 'Save' }).first().click();
  await expect(page.getByText(/the goal too/)).toBeVisible();
  await page.getByRole('button', { name: 'Convert values' }).click();
  await expect(page.getByRole('button', { name: /Bodyweight/ })).toContainText('176 lbs');
  await editor();
  await expect(page.getByLabel('Target value (lbs)')).toHaveValue(/^169\.7/);
});

test('a goal refuses an invalid target instead of saving 0', async ({ page }) => {
  await openApp(page);
  await page.getByRole('button', { name: 'Start New Workout' }).click();
  await page.getByRole('button', { name: 'Chest' }).click();
  await page.getByRole('button', { name: 'Flat Barbell Bench Press' }).first().click();
  await expect(page.getByRole('tab', { name: 'Track' })).toBeVisible();
  const exerciseId = /\/train\/[^/]+\/(\d+)/.exec(page.url())?.[1];
  const goals = `/#/exercise/${exerciseId}/records?tab=goals`;
  await page.goto(goals);
  const dialog = page.getByRole('dialog');
  // An empty required field is refused on a new goal.
  await page.getByRole('button', { name: 'Add goal' }).click();
  await dialog.getByLabel('Type').selectOption({ label: 'Max Weight' });
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('status')).toHaveText('Please enter valid values');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('textbox', { name: 'Weight (kg)' }).fill('100');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Max Weight: 100 kg')).toBeVisible();
  // A typo on an existing goal keeps its target instead of overwriting it with 0.
  await page.getByRole('button', { name: /Max Weight: 100 kg/ }).click();
  await dialog.getByRole('textbox', { name: 'Weight (kg)' }).fill('1o0');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('status')).toHaveText('Please enter valid values');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByText('Max Weight: 100 kg')).toBeVisible();
  // The measurement editor refuses a specific goal without a target the same way.
  await page.goto('/#/body/measurement/1');
  await page.getByLabel('Goal').selectOption({ label: 'Specific value' });
  await page.getByRole('button', { name: 'Save' }).first().click();
  await expect(page.getByRole('status')).toHaveText('Enter a goal value');
  await expect(page.getByText('Edit Measurement')).toBeVisible();
});

test('distance goals use the goal unit, weighted timed days show Max Weight, and 1RM cap applies across Stats, Goals and History', async ({
  page,
}) => {
  await openApp(page);
  // 1. Distance goal in metres displays current progress in metres, not km.
  await page.getByRole('button', { name: 'Start New Workout' }).click();
  await page.getByRole('button', { name: 'Cardio' }).click();
  await page.getByRole('button', { name: 'Running (Outdoor)' }).first().click();
  await page.getByRole('textbox', { name: 'Distance' }).fill('250');
  await page.getByRole('textbox', { name: 'Minutes' }).fill('1');
  await page.getByTestId('save-set').click();
  await page.getByRole('button', { name: 'Records, stats and goals' }).click();
  await page.getByRole('tab', { name: 'Goals' }).click();
  await page.getByRole('button', { name: 'Add goal' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Type').selectOption({ label: 'Max Distance' });
  await dialog.getByRole('combobox', { name: 'Distance unit' }).selectOption({ label: 'm' });
  await dialog.getByRole('textbox', { name: 'Distance' }).fill('500');
  await dialog.getByRole('button', { name: 'Save' }).click();
  const goalCard = page.getByRole('button', { name: /Max Distance: 500 m/ });
  await expect(goalCard).toContainText('250 m');
  await expect(goalCard).toContainText('50%');

  // 2. WEIGHT_AND_TIME exercise (Plank) shows Max Weight in the History day popup.
  await page.goto('/#/exercises');
  await page.getByRole('button', { name: 'Abs' }).click();
  await page.getByRole('button', { name: 'Plank', exact: true }).first().click();
  await page.getByRole('textbox', { name: /^Weight/ }).fill('10');
  await page.getByRole('textbox', { name: 'Minutes' }).fill('1');
  await page.getByTestId('save-set').click();
  await page.getByRole('tab', { name: 'History' }).click();
  await page.getByRole('button', { name: /Current$/ }).click();
  await expect(dialog.getByText('Max Weight')).toBeVisible();
  await expect(dialog.getByText('10 kg (10 kg × 1:00)')).toBeVisible();
  await page.keyboard.press('Escape');

  // 3. Estimated 1RM rep cap applies consistently to Records, Stats, Goals and History day stats.
  await page.goto('/#/exercises');
  await page.getByRole('button', { name: 'Chest' }).click();
  await page.getByRole('button', { name: 'Flat Barbell Bench Press' }).first().click();
  await page.getByRole('textbox', { name: /^Weight/ }).fill('50');
  await page.getByRole('textbox', { name: 'Reps', exact: true }).fill('30');
  await page.getByTestId('save-set').click();
  await page.getByRole('textbox', { name: /^Weight/ }).fill('100');
  await page.getByRole('textbox', { name: 'Reps', exact: true }).fill('5');
  await page.getByTestId('save-set').click();
  await page.getByRole('button', { name: 'Records, stats and goals' }).click();
  await page.getByRole('button', { name: 'Estimated' }).click();
  await page.getByRole('button', { name: 'Estimated 1RM settings' }).click();
  await dialog.getByLabel('Ignore sets with more reps than').selectOption('10');
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByText('112.5 kg')).toBeVisible();
  await page.getByRole('tab', { name: 'Stats' }).click();
  await expect(page.getByRole('button', { name: /Max Estimated 1RM/ })).toContainText('112.5 kg');
  await page.getByRole('tab', { name: 'Goals' }).click();
  await page.getByRole('button', { name: 'Add goal' }).click();
  await dialog.getByLabel('Type').selectOption({ label: 'Estimated 1RM' });
  await dialog.getByRole('textbox', { name: 'Weight (kg)' }).fill('200');
  await dialog.getByRole('button', { name: 'Save' }).click();
  const ormGoal = page.getByRole('button', { name: /Estimated 1RM: 200 kg/ });
  await expect(ormGoal).toContainText('112.5 kg');
  await expect(ormGoal).toContainText('56%');
  await page.goBack();
  await page.getByRole('tab', { name: 'History' }).click();
  await page.getByRole('button', { name: /Current$/ }).click();
  await expect(dialog.getByText('112.5 kg (100 kg × 5 reps)')).toBeVisible();
});

test('Update keeps the exact weight of a set whose lbs field was not touched', async ({ page }) => {
  await openApp(page);
  await page.getByRole('button', { name: 'Start New Workout' }).click();
  await page.getByRole('button', { name: 'Chest' }).click();
  await page.getByRole('button', { name: 'Flat Barbell Bench Press' }).first().click();
  await page.getByRole('textbox', { name: /^Weight/ }).fill('20');
  await page.getByRole('textbox', { name: 'Reps', exact: true }).fill('5');
  await page.getByTestId('save-set').click();
  const list = page.getByTestId('set-list');
  await expect(list.getByRole('button', { name: 'Set 1: 20 kg × 5 reps' })).toBeVisible();
  const track = `/${new URL(page.url()).hash}`; // /#/train/<date>/<exerciseId>
  // In lbs the set reads 44.09; selecting it and tapping Update must not save 44.09 lbs = 19.9989 kg.
  await page.goto('/#/settings');
  await page.getByLabel('Unit System').selectOption({ label: 'Imperial (lbs)' });
  await page.goto(track);
  await list.getByRole('button', { name: 'Set 1: 44.09 lbs × 5 reps' }).click();
  await expect(page.getByRole('textbox', { name: /^Weight/ })).toHaveValue('44.09');
  await page.getByRole('button', { name: 'Update' }).click();
  await expect(page.getByTestId('save-set')).toBeVisible();
  // Back in metric the set's volume is still exactly 100 kg (19.9989 kg × 5 would read 99.99 kg).
  await page.goto('/#/settings');
  await page.getByLabel('Unit System').selectOption({ label: 'Metric (kg)' });
  await page.goto(track);
  await page.getByRole('tab', { name: 'History' }).click();
  await page.getByRole('button', { name: 'Set 1: 20 kg × 5 reps' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Total Volume', { exact: true })).toBeVisible();
  await expect(dialog.getByText('100 kg', { exact: true })).toBeVisible();
});

test.describe('local dates', () => {
  // UTC+14 without DST: 20:00Z on the 12th is already the 13th locally.
  test.use({ timezoneId: 'Pacific/Kiritimati' });

  test('shows the last backup on its local calendar day', async ({ page }) => {
    await page.addInitScript(() =>
      localStorage.setItem('workoutnotes.lastBackupAt', '2026-09-12T20:00:00.000Z'),
    );
    await openApp(page);
    await page.goto('/#/settings');
    await expect(page.getByText('Last backup: 13 Sep 2026.')).toBeVisible();
  });

  test('Log All on today returns to the Home route', async ({ page }) => {
    await openApp(page);
    await page.goto('/#/routine/new');
    await page.getByLabel('Name').fill('PPL');
    await page.getByRole('button', { name: 'Save' }).last().click();
    await expect(page.getByText('Edit mode')).toBeVisible();
    await page.getByPlaceholder(/Day name/).fill('Push');
    await page.getByRole('button', { name: 'Create day' }).click();
    await page.getByRole('button', { name: 'Add exercise to day' }).click();
    await page.getByRole('button', { name: 'Chest' }).click();
    await page.getByRole('button', { name: 'Flat Barbell Bench Press' }).first().click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Add Set' }).click();
    await dialog.getByRole('textbox', { name: 'Weight' }).fill('60');
    await dialog.getByRole('textbox', { name: 'Reps' }).fill('8');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('60 kg × 8 reps')).toBeVisible();
    await page.goto('/#/routine/1');
    await page.getByRole('button', { name: 'Log All' }).first().click();
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(page).toHaveURL(/#\/$/);
    // Home's card (the routine view's exercise row carries the same name) shows the set as value
    // columns (`SetValues`), whose accessible name is the plain text.
    await expect(page.locator('.exercise-card')).toHaveAccessibleName(
      'Flat Barbell Bench Press 60 kg × 8 reps',
    );
  });
});

test('the custom unit dialog starts empty each time it opens', async ({ page }) => {
  await openApp(page);
  await page.goto('/#/body/measurement/new');
  const dialog = page.getByRole('dialog');
  await page.getByRole('button', { name: 'Custom unit' }).click();
  await dialog.getByLabel('Name', { exact: true }).fill('Kilocalories');
  await dialog.getByLabel('Short name').fill('kcal');
  await dialog.getByRole('button', { name: 'Save' }).click();
  const unit = page.getByRole('combobox').first();
  await expect(unit.getByRole('option', { name: 'Kilocalories (kcal)' })).toHaveCount(1);
  await expect(unit).toHaveValue(/\d+/);
  // Reopened, the dialog is blank again: a second Save cannot create a duplicate unit.
  await page.getByRole('button', { name: 'Custom unit' }).click();
  await expect(dialog.getByLabel('Name', { exact: true })).toHaveValue('');
  await expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled();
});

test('the Calendar exercise filter dialog shows the current filter when reopened', async ({ page }) => {
  await openApp(page);
  await restoreFixture(page);
  await page.goto('/#/calendar');
  const dialog = page.getByRole('dialog');
  const openFilter = async () => {
    await page.getByRole('button', { name: 'Calendar menu' }).click();
    await page.getByRole('button', { name: /^(Exercise Filter|Edit exercise filter)$/ }).click();
  };
  await openFilter();
  await dialog.getByLabel('Min weight (kg)').fill('80');
  await dialog.getByLabel('Min reps').fill('5');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(/workouts \(filtered\)/)).toBeVisible();
  // Reopened: the saved values are shown; Reset clears the filter...
  await openFilter();
  await expect(dialog.getByLabel('Min weight (kg)')).toHaveValue('80');
  await dialog.getByRole('button', { name: 'Reset' }).click();
  await expect(page.getByText(/workouts \(filtered\)/)).toHaveCount(0);
  // ...and the next opening starts from the cleared filter instead of the old values.
  await openFilter();
  await expect(dialog.getByLabel('Min weight (kg)')).toHaveValue('');
  await expect(dialog.getByLabel('Min reps')).toHaveValue('');
});

test("the set-row trophy opens that rep count's record history", async ({ page }) => {
  await openApp(page);
  await page.getByRole('button', { name: 'Start New Workout' }).click();
  await page.getByRole('button', { name: 'Chest' }).click();
  await page.getByRole('button', { name: 'Flat Barbell Bench Press' }).first().click();
  await page.getByRole('textbox', { name: /^Weight/ }).fill('100');
  await page.getByRole('textbox', { name: 'Reps', exact: true }).fill('5');
  await page.getByTestId('save-set').click();
  await page.getByRole('button', { name: 'Personal record' }).click();
  // Lands on Records with the 5RM history dialog already open for the tapped set.
  await expect(page).toHaveURL(/\/records\?.*reps=5/);
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('5RM history')).toBeVisible();
  await expect(dialog.getByText('100 kg')).toBeVisible();
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toBeHidden();
  await expect(page).not.toHaveURL(/reps=/);
  // The rep-max row opens the same dialog again.
  await page.getByRole('button', { name: /^5RM/ }).click();
  await expect(dialog.getByText('5RM history')).toBeVisible();
});

test('Stats Workout period shows and computes the same date', async ({ page }) => {
  await openApp(page);
  await restoreFixture(page);
  // Reach the bench press through the Track screen, whose URL carries the exercise id.
  await page.goto('/#/');
  await page.getByRole('button', { name: 'Start New Workout' }).click();
  await page.getByRole('button', { name: 'Chest' }).click();
  await page.getByRole('button', { name: 'Flat Barbell Bench Press' }).first().click();
  await expect(page.getByRole('tab', { name: 'Track' })).toBeVisible();
  const exerciseId = /\/train\/[^/]+\/(\d+)/.exec(page.url())?.[1];
  const stats = `/#/exercise/${exerciseId}/records?tab=stats`;
  // The viewed date has sets for this exercise: it is the Workout date.
  await page.goto(`${stats}&date=2026-09-04`);
  await page.getByLabel('Period').selectOption({ label: 'Workout' });
  await expect(page.getByLabel(/^Date/)).toHaveValue('2026-09-04');
  await expect(page.getByText('4 Sep 2026 – 4 Sep 2026')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sets 2' })).toBeVisible();
  // No viewed date (today, no bench sets): the latest workout is shown AND computed. Leaving the
  // screen first remounts the tab, which seeds its date from the route once.
  await page.goto('/#/');
  await page.goto(stats);
  await page.getByLabel('Period').selectOption({ label: 'Workout' });
  await expect(page.getByLabel(/^Date/)).toHaveValue('2026-09-08');
  await expect(page.getByText('8 Sep 2026 – 8 Sep 2026')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sets 1' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Max Weight 85 kg/ })).toBeVisible();
  // Picking another workout recomputes for it.
  await page.getByLabel(/^Date/).selectOption('2026-09-01');
  await expect(page.getByRole('button', { name: 'Sets 3' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Max Weight 80 kg/ })).toBeVisible();
});

test('body graph day popup hides disabled measurements', async ({ page }) => {
  await openApp(page);
  await page.goto('/#/body');
  // Record today's Bodyweight and Body Fat (both enabled by default).
  for (const [name, value] of [
    ['Bodyweight', '80'],
    ['Body Fat', '15'],
  ] as const) {
    await page.getByRole('button', { name }).click();
    await page
      .getByRole('dialog')
      .getByRole('textbox', { name: /^Value/ })
      .fill(value);
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('button', { name })).toContainText(value);
  }
  // Disable Body Fat.
  await page.getByRole('button', { name: 'Configure measurements' }).click();
  await page.getByRole('checkbox', { name: 'Enable Body Fat' }).click();
  await page.goto('/#/body');
  // Graph -> select the only point -> open the day popup.
  await page.getByRole('tab', { name: 'Graph' }).click();
  await page.getByRole('button', { name: 'Next point' }).click();
  await page.locator('.point-details__body').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Bodyweight')).toBeVisible();
  await expect(dialog.getByText('Body Fat')).toHaveCount(0);
  await expect(dialog.getByText('?', { exact: true })).toHaveCount(0);
});

test('entering copy mode by URL forgets the day tapped in the workout popup', async ({ page }) => {
  await openApp(page);
  await restoreFixture(page);
  await page.goto('/#/calendar?date=2026-09-08');
  await page.getByRole('button', { name: '2026-09-08' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: 'Go To' })).toBeVisible();
  // Same screen, copy mode: no dialog stays or opens for the day tapped in the other mode.
  await page.goto('/#/calendar?date=2026-09-08&copy=1');
  await expect(page.getByText('Select the workout you would like to copy')).toBeVisible();
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  // Back into the mode the day was tapped in: the popup does not come back by itself either.
  await page.goBack();
  await expect(page.getByText('Select the workout you would like to copy')).toHaveCount(0);
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  await page.goForward();
  await page.getByRole('button', { name: '2026-09-01' }).click();
  await expect(dialog.getByText(/^Copy from/)).toBeVisible();
});

test('a Home dialog closed by the date moving on does not reopen on the way back', async ({ page }) => {
  await openApp(page);
  await restoreFixture(page);
  // Two adjacent Home entries (the same screen stays mounted across them).
  await page.goto('/#/workout/2026-09-04');
  await page.goto('/#/workout/2026-09-08');
  await page.getByRole('button', { name: 'More options' }).click();
  await page.getByRole('menuitem', { name: 'Comment Workout' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Comment Workout')).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/2026-09-04/);
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  await page.goForward();
  await expect(page).toHaveURL(/2026-09-08/);
  await expect(page.locator('dialog[open]')).toHaveCount(0);
});

test("the Exercise List's History entry opens the tracked day's History tab", async ({ page }) => {
  await openApp(page);
  await restoreFixture(page);
  await page.goto('/#/exercises?date=2026-09-08');
  await page.getByRole('button', { name: 'Chest' }).click();
  const row = page.locator('.list__item', {
    has: page.getByText('Flat Barbell Bench Press', { exact: true }),
  });
  await row.first().getByRole('button', { name: 'More options' }).click();
  await page.getByRole('menuitem', { name: 'History' }).click();
  await expect(page).toHaveURL(/\/train\/2026-09-08\/\d+\?tab=history/);
  await expect(page.getByRole('tab', { name: 'History', selected: true })).toBeVisible();
  // Not the read-only overview: a set can still be copied into the tracked day.
  await page
    .getByRole('button', { name: /^Set 1:/ })
    .first()
    .click();
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Copy Set' })).toBeVisible();
});

test('restores a FitNotes backup and exports one', async ({ page }) => {
  await openApp(page);
  await page.getByRole('button', { name: 'More options' }).click();
  await page.getByRole('menuitem', { name: 'Settings' }).click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Restore Backup…' }).click();
  await (await chooser).setFiles(FIXTURE);
  await page.getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(page.getByText('Backup restored')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('dialog').getByText('10', { exact: true })).toBeVisible(); // sets
  await page.getByRole('button', { name: 'OK' }).click();
  // The restored workout of 2026-09-08 is visible from the calendar.
  await page.goto('/#/workout/2026-09-08');
  await expect(page.getByText('Deload next week')).toBeVisible();
  await expect(page.getByRole('button', { name: /85 kg × 5 reps/ })).toBeVisible();

  // Export produces a SQLite file with the FitNotes header.
  await page.goto('/#/settings');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save Backup' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^FitNotes_Backup_\d{4}_\d{2}_\d{2}_\d{2}_\d{2}_\d{2}\.fitnotes$/);
  const path = await file.path();
  const bytes = readFileSync(path);
  expect(bytes.subarray(0, 15).toString()).toBe('SQLite format 3');
});

test('the weight increment field shows a restored value and does not write the old one back', async ({
  page,
}) => {
  await openApp(page);
  await page.goto('/#/settings');
  const increment = page.getByRole('textbox', { name: /Default Weight Increment/ });
  await increment.fill('5');
  await increment.blur();
  // Restore the fixture (increment 2.5) without leaving Settings.
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Restore Backup…' }).click();
  await (await chooser).setFiles(FIXTURE);
  await page.getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(page.getByText('Backup restored')).toBeVisible({ timeout: 30_000 });
  await page.getByRole('dialog').press('Escape');
  await expect(page).toHaveURL(/#\/settings$/);
  await expect(increment).toHaveValue('2.5');
  await increment.focus();
  await increment.blur();
  await page.waitForTimeout(1200);
  await page.reload();
  await expect(increment).toHaveValue('2.5', { timeout: 30_000 });
});

test('Delete Workout History lists its rollback snapshot without leaving Settings', async ({ page }) => {
  await openApp(page);
  await restoreFixture(page);
  await page.goto('/#/settings');
  await expect(page.getByText(/^Before restore · /)).toBeVisible();
  await page.getByRole('button', { name: /Delete Workout History/ }).click();
  const dialog = page.getByRole('dialog');
  const deleteBtn = dialog.getByRole('button', { name: 'Delete…' });
  // Inverted and empty ranges are refused before taking a rollback snapshot.
  await dialog.getByLabel('From').fill('2026-09-10');
  await dialog.getByLabel('To').fill('2026-09-01');
  await expect(dialog.getByText('From date must be on or before To date.')).toBeVisible();
  await expect(deleteBtn).toBeDisabled();
  await dialog.getByLabel('From').fill('2020-01-01');
  await dialog.getByLabel('To').fill('2020-01-31');
  await expect(dialog.getByText('No workout history in this range.')).toBeVisible();
  await expect(deleteBtn).toBeDisabled();
  await expect(page.getByText(/^Before deleting history · /)).toHaveCount(0);
  // Clearing the dates restores the full-history match and takes a snapshot once confirmed.
  await dialog.getByLabel('From').fill('');
  await dialog.getByLabel('To').fill('');
  await expect(deleteBtn).toBeEnabled();
  await deleteBtn.click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('Deleted 10 sets');
  await expect(page.getByText(/^Before deleting history · /)).toBeVisible();
});

test('Copy Previous Workout picks the workout on the calendar first', async ({ page }) => {
  await openApp(page);
  await page.goto('/#/settings');
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Restore Backup…' }).click();
  await (await chooser).setFiles(FIXTURE);
  await page.getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(page.getByText('Backup restored')).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'OK' }).click();

  // An empty day after the last workout offers Copy Previous Workout.
  await page.goto('/#/workout/2026-09-10');
  await page.getByRole('button', { name: 'Copy Previous Workout' }).click();
  // First step: the calendar asks which workout to copy.
  await expect(page.getByText('Select the workout you would like to copy')).toBeVisible();
  // Days without a workout do nothing.
  await page.getByRole('button', { name: '2026-09-09' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  // Tapping a workout opens the set-selection dialog.
  await page.getByRole('button', { name: '2026-09-08' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Copy from')).toBeVisible();
  await dialog.getByRole('button', { name: 'Copy', exact: true }).click();
  await expect(page.getByText('Copied 3 sets')).toBeVisible();
  // Back on the target day with the copied sets.
  await expect(page).toHaveURL(/#\/workout\/2026-09-10$/);
  await expect(page.getByText('2 exercises · 3 sets')).toBeVisible();
  await expect(page.getByRole('button', { name: /Flat Barbell Bench Press 85 kg × 5 reps/ })).toBeVisible();
});

test('set-selection rows toggle across their full area without dead zones', async ({ page }) => {
  await openApp(page);
  await restoreFixture(page);
  await page.goto('/#/calendar?date=2026-09-10&copy=1');
  await page.getByRole('button', { name: '2026-09-08' }).click();
  const dialog = page.getByRole('dialog');
  const setRows = dialog.locator('.set-select__set');
  await expect(setRows).toHaveCount(3);

  // Each row is a tall full-width manipulation button (no 22px-only checkbox dead zone).
  const firstBox = (await setRows.nth(0).boundingBox())!;
  const secondBox = (await setRows.nth(1).boundingBox())!;
  expect(firstBox.height).toBeGreaterThanOrEqual(56);
  expect(await setRows.nth(0).evaluate((el) => getComputedStyle(el).touchAction)).toBe('manipulation');

  // Clicking in the top-right and bottom-right padding around the visual checkbox toggles cleanly,
  // and an immediate accidental second tap on the same row is ignored while adjacent rows still toggle.
  await page.mouse.click(firstBox.x + firstBox.width - 4, firstBox.y + 4);
  await page.mouse.click(firstBox.x + firstBox.width - 4, firstBox.y + firstBox.height - 4);
  await page.mouse.click(secondBox.x + secondBox.width - 4, secondBox.y + secondBox.height - 4);
  await expect(setRows.nth(0)).toHaveAttribute('aria-checked', 'false');
  await expect(setRows.nth(1)).toHaveAttribute('aria-checked', 'false');
  await expect(setRows.nth(2)).toHaveAttribute('aria-checked', 'true');

  // Deliberately re-tapping the same row after the guard window toggles it back on.
  await page.waitForTimeout(450);
  await setRows.nth(0).click();
  await expect(setRows.nth(0)).toHaveAttribute('aria-checked', 'true');
  await page.waitForTimeout(450);
  await setRows.nth(0).click();
  await expect(setRows.nth(0)).toHaveAttribute('aria-checked', 'false');

  await dialog.getByRole('button', { name: 'Copy', exact: true }).click();
  await expect(page.getByText('Copied 1 set')).toBeVisible();
});

test('a distance goal keeps its distance when saved after a change of unit system', async ({ page }) => {
  await openApp(page);
  await page.goto('/#/settings');
  await page.getByLabel('Unit System').selectOption({ label: 'Imperial (lbs)' });
  // Reach Cycling's goals through the Track screen, whose URL carries the exercise id.
  await page.goto('/#/');
  await page.getByRole('button', { name: 'Start New Workout' }).click();
  await page.getByRole('button', { name: 'Cardio' }).click();
  await page.getByRole('button', { name: 'Cycling' }).first().click();
  await expect(page.getByRole('tab', { name: 'Track' })).toBeVisible();
  const exerciseId = /\/train\/[^/]+\/(\d+)/.exec(page.url())?.[1];
  const goals = `/#/exercise/${exerciseId}/records?tab=goals`;
  await page.goto(goals);
  await page.getByRole('button', { name: 'Add goal' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Type').selectOption({ label: 'Max Distance' });
  await expect(dialog.getByLabel('Distance unit')).toHaveValue(String(DistanceUnit.MILES));
  await dialog.getByRole('textbox', { name: 'Distance', exact: true }).fill('1');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Max Distance: 1 mi')).toBeVisible();
  // Metric now; opening the goal shows it in its own unit and saving it changes nothing.
  await page.goto('/#/settings');
  await page.getByLabel('Unit System').selectOption({ label: 'Metric (kg)' });
  await page.goto(goals);
  await page.getByRole('button', { name: /Max Distance: 1 mi/ }).click();
  await expect(dialog.getByRole('textbox', { name: 'Distance', exact: true })).toHaveValue('1');
  await expect(dialog.getByLabel('Distance unit')).toHaveValue(String(DistanceUnit.MILES));
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Max Distance: 1 mi')).toBeVisible();
  await page.waitForTimeout(1200);
  await page.reload();
  await expect(page.getByText('Max Distance: 1 mi')).toBeVisible({ timeout: 30_000 });
});

test('a second tab takes the database over and the first one stops', async ({ page, context }) => {
  await openApp(page);
  await page.getByRole('button', { name: 'Start New Workout' }).click();
  await page.getByRole('button', { name: 'Chest' }).click();
  await page.getByRole('button', { name: 'Flat Barbell Bench Press' }).first().click();
  await page.getByRole('textbox', { name: /^Weight/ }).fill('100');
  await page.getByRole('textbox', { name: 'Reps', exact: true }).fill('5');
  await page.getByTestId('save-set').click();
  // Open a second tab straight away: the first must flush its (still debounced) set and stop.
  const second = await context.newPage();
  await second.goto('/');
  await expect(page.getByText('WorkoutNotes is open in another window')).toBeVisible({ timeout: 30_000 });
  await expect(second.getByRole('button', { name: 'Flat Barbell Bench Press 100 kg × 5 reps' })).toBeVisible({
    timeout: 30_000,
  });
  // Taking it back reloads the first tab where it was (the Track tab) and stops the second one.
  await page.getByRole('button', { name: 'Use WorkoutNotes here' }).click();
  await expect(
    page.getByTestId('set-list').getByRole('button', { name: 'Set 1: 100 kg × 5 reps' }),
  ).toBeVisible({
    timeout: 30_000,
  });
  await expect(second.getByText('WorkoutNotes is open in another window')).toBeVisible({ timeout: 30_000 });
});

test('a third window opened during a slow handover gets the database after the second', async ({
  page,
  context,
}) => {
  await openApp(page);
  // Hold every IndexedDB open in the first window until the test lets it go: its persist, and so
  // its handover, stay in flight while the other two windows start.
  await page.evaluate(() => {
    const realOpen = indexedDB.open.bind(indexedDB);
    const gate = new Promise<void>((resolve) => {
      (window as unknown as { resumeSaves: () => void }).resumeSaves = resolve;
    });
    indexedDB.open = (name: string, version?: number) => {
      // Request-shaped stand-in whose events fire once the gate opens and the real open finishes.
      const req = {
        result: undefined as unknown,
        error: null as unknown,
        onsuccess: null as ((e: Event) => void) | null,
        onerror: null as ((e: Event) => void) | null,
        onupgradeneeded: null as ((e: Event) => void) | null,
        onblocked: null as ((e: Event) => void) | null,
      };
      void gate.then(() => {
        const real = realOpen(name, version);
        real.onupgradeneeded = (e) => {
          req.result = real.result;
          req.onupgradeneeded?.(e);
        };
        real.onblocked = (e) => req.onblocked?.(e);
        real.onsuccess = (e) => {
          req.result = real.result;
          req.onsuccess?.(e);
        };
        real.onerror = (e) => {
          req.error = real.error;
          req.onerror?.(e);
        };
      });
      return req as unknown as IDBOpenDBRequest;
    };
  });
  await page.getByRole('button', { name: 'Start New Workout' }).click();
  await page.getByRole('button', { name: 'Chest' }).click();
  await page.getByRole('button', { name: 'Flat Barbell Bench Press' }).first().click();
  await page.getByRole('textbox', { name: /^Weight/ }).fill('100');
  await page.getByRole('textbox', { name: 'Reps', exact: true }).fill('5');
  await page.getByTestId('save-set').click();
  // The second window asks the first to hand over and queues for the lock; the third asks while
  // the second is still queued, so only the second can hear it.
  const second = await context.newPage();
  await second.goto('/');
  const third = await context.newPage();
  await third.goto('/');
  const waiting = 'Waiting for the other WorkoutNotes window to save…';
  await expect(second.getByText(waiting)).toBeVisible({ timeout: 30_000 });
  await expect(third.getByText(waiting)).toBeVisible({ timeout: 30_000 });
  await page.evaluate(() => (window as unknown as { resumeSaves: () => void }).resumeSaves());
  // First to second, then straight on to the third, which gets the set the first window saved.
  await expect(page.getByText('WorkoutNotes is open in another window')).toBeVisible({ timeout: 30_000 });
  await expect(third.getByRole('button', { name: 'Flat Barbell Bench Press 100 kg × 5 reps' })).toBeVisible({
    timeout: 30_000,
  });
  await expect(second.getByText('WorkoutNotes is open in another window')).toBeVisible({ timeout: 30_000 });
});

test('handover waits for an in-flight destructive snapshot and leaves no unhandled rejection', async ({
  page,
  context,
}) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  await openApp(page);
  await restoreFixture(page);
  await page.goto('/#/settings');
  await expect(page.getByText(/^Before restore · /)).toBeVisible();
  // Hold the next IndexedDB open so Delete Workout History's snapshot stays in flight while a
  // second window asks to take over.
  await page.evaluate(() => {
    const realOpen = indexedDB.open.bind(indexedDB);
    const gate = new Promise<void>((resolve) => {
      (window as unknown as { resumeSnapshot: () => void }).resumeSnapshot = resolve;
    });
    indexedDB.open = (name: string, version?: number) => {
      const req = {
        result: undefined as unknown,
        error: null as unknown,
        onsuccess: null as ((e: Event) => void) | null,
        onerror: null as ((e: Event) => void) | null,
        onupgradeneeded: null as ((e: Event) => void) | null,
        onblocked: null as ((e: Event) => void) | null,
      };
      void gate.then(() => {
        const real = realOpen(name, version);
        real.onupgradeneeded = (e) => {
          req.result = real.result;
          req.onupgradeneeded?.(e);
        };
        real.onblocked = (e) => req.onblocked?.(e);
        real.onsuccess = (e) => {
          req.result = real.result;
          req.onsuccess?.(e);
        };
        real.onerror = (e) => {
          req.error = real.error;
          req.onerror?.(e);
        };
      });
      return req as unknown as IDBOpenDBRequest;
    };
  });
  await page.getByRole('button', { name: /Delete Workout History/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete…' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByText('Deleting workout history…')).toBeVisible();

  const second = await context.newPage();
  await second.goto('/#/settings');
  await expect(second.getByText('Waiting for the other WorkoutNotes window to save…')).toBeVisible({
    timeout: 30_000,
  });

  await page.evaluate(() => (window as unknown as { resumeSnapshot: () => void }).resumeSnapshot());
  await expect(page.getByText('WorkoutNotes is open in another window')).toBeVisible({ timeout: 30_000 });
  // The second window took over only after the snapshot finished; the history was not deleted.
  await expect(second.getByText(/^Before deleting history · /)).toBeVisible({ timeout: 30_000 });
  await expect(second.getByText('96 exercises · 3 workouts · 10 sets')).toBeVisible();
  expect(pageErrors).toEqual([]);
});

test('Settings snapshot errors and blocked clipboard leave no unhandled rejections, and routine menu anchors to its row', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  await openApp(page);
  await restoreFixture(page);

  // 1. Share Workout Copy handles a denied/missing clipboard cleanly instead of throwing.
  await page.goto('/#/workout/2026-09-08');
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: () => Promise.reject(new DOMException('Denied', 'NotAllowedError')) },
    });
  });
  await page.getByRole('button', { name: 'More options' }).click();
  await page.getByRole('menuitem', { name: 'Share Workout' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Copy' }).click();
  await expect(page.getByRole('status')).toHaveText('Could not copy to clipboard');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();

  // 2. Routine Editor exercise menu anchors to the tapped row even when focus stays on document.body (iOS Safari).
  await page.goto('/#/routine/1/edit');
  const row = page.getByRole('button', { name: /^Flat Barbell Bench Press/ });
  const rowBox = await row.boundingBox();
  if (!rowBox) throw new Error('routine exercise row not laid out');
  const activeWasBody = await row.evaluate((el) => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    return document.activeElement === document.body;
  });
  expect(activeWasBody).toBe(true);
  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  const menuBox = await menu.boundingBox();
  if (!menuBox) throw new Error('exercise menu not laid out');
  expect(menuBox.y).toBeGreaterThanOrEqual(rowBox.y + rowBox.height - 2);
  expect(menuBox.y).toBeLessThan(rowBox.y + rowBox.height + 20);
  await page.keyboard.press('Escape');

  // 3. Settings survives IndexedDB failure while listing snapshots without an unhandled rejection.
  await page.evaluate(() => {
    indexedDB.open = () => {
      const req = {
        error: new DOMException('IndexedDB unavailable', 'UnknownError'),
        onerror: null as ((e: Event) => void) | null,
        onsuccess: null as ((e: Event) => void) | null,
        onupgradeneeded: null as ((e: Event) => void) | null,
        onblocked: null as ((e: Event) => void) | null,
      };
      queueMicrotask(() => req.onerror?.(new Event('error')));
      return req as unknown as IDBOpenDBRequest;
    };
  });
  await page.goto('/#/settings');
  await expect(page.getByText('96 exercises · 3 workouts · 10 sets')).toBeVisible();
  await page.waitForTimeout(100);
  expect(pageErrors).toEqual([]);
});

test('a window on the Recovery screen hands the database over to a new one', async ({ page, context }) => {
  await openApp(page);
  // Replace the stored database with garbage, then reload into the Recovery screen.
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const req = indexedDB.open('workoutnotes', 1);
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const tx = req.result.transaction('blobs', 'readwrite');
          tx.objectStore('blobs').put(new Uint8Array(4096).fill(0x41), 'main');
          tx.onerror = () => reject(tx.error);
          tx.oncomplete = () => {
            req.result.close();
            resolve();
          };
        };
      }),
  );
  await page.reload();
  await expect(page.getByText('WorkoutNotes could not open its database')).toBeVisible({ timeout: 30_000 });
  // A second window must not wait for the first one to close: it gets the lock and the same screen.
  const second = await context.newPage();
  await second.goto('/');
  await expect(page.getByText('WorkoutNotes is open in another window')).toBeVisible({ timeout: 30_000 });
  await expect(second.getByText('WorkoutNotes could not open its database')).toBeVisible({ timeout: 30_000 });
  await second.getByRole('button', { name: 'Start with an empty database' }).click();
  await expect(second.getByText('Start New Workout').first()).toBeVisible({ timeout: 30_000 });
});

test('a stored database with damaged data pages reaches the Recovery screen and a snapshot restores it', async ({
  page,
}) => {
  await openApp(page);
  // A set of our own, so the snapshot taken by the restore below is recognisably this data.
  await page.getByRole('button', { name: 'Start New Workout' }).click();
  await page.getByRole('button', { name: 'Chest' }).click();
  await page.getByRole('button', { name: 'Flat Barbell Bench Press' }).first().click();
  await page.getByRole('textbox', { name: /^Weight/ }).fill('100');
  await page.getByRole('textbox', { name: 'Reps', exact: true }).fill('5');
  await page.getByTestId('save-set').click();
  await expect(
    page.getByTestId('set-list').getByRole('button', { name: 'Set 1: 100 kg × 5 reps' }),
  ).toBeVisible();
  // Restoring the fixture flushes that set and keeps it as the "Before restore" snapshot.
  await restoreFixture(page);
  // The fixture with its training_log root page overwritten: header and schema page are intact,
  // so opening and reconciling succeed and only a walk of the data pages tells it is damaged.
  const damaged = damageTableRootPage(await loadSqlJs(), readFileSync(FIXTURE), 'training_log');
  await page.evaluate(
    (base64) =>
      new Promise<void>((resolve, reject) => {
        const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
        const req = indexedDB.open('workoutnotes', 1);
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const tx = req.result.transaction('blobs', 'readwrite');
          tx.objectStore('blobs').put(bytes, 'main');
          tx.onerror = () => reject(tx.error);
          tx.oncomplete = () => {
            req.result.close();
            resolve();
          };
        };
      }),
    Buffer.from(damaged).toString('base64'),
  );
  // Leaving the settings route: a URL without the fragment is a full navigation, so the app boots again.
  await page.goto('/');
  await expect(page.getByText('WorkoutNotes could not open its database')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/^The database is damaged/)).toBeVisible();
  await page.getByRole('button', { name: /^Restore snapshot: Before restore/ }).click();
  await expect(page.getByRole('button', { name: 'Flat Barbell Bench Press 100 kg × 5 reps' })).toBeVisible({
    timeout: 30_000,
  });
});

test('ships a Content Security Policy that the app runs cleanly under', async ({ page }) => {
  const violations: string[] = [];
  page.on('console', (msg) => {
    if (/Content.Security.Policy/i.test(msg.text())) violations.push(msg.text());
  });
  await openApp(page);
  const csp = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
  expect(csp).toContain("connect-src 'self'");
  // Exercise the WASM database, styles and a download under the policy.
  await page.getByRole('button', { name: 'Start New Workout' }).click();
  await page.getByRole('button', { name: 'Chest' }).click();
  await page.getByRole('button', { name: 'Flat Barbell Bench Press' }).first().click();
  await page.getByRole('textbox', { name: /^Weight/ }).fill('100');
  await page.getByRole('textbox', { name: 'Reps', exact: true }).fill('5');
  await page.getByTestId('save-set').click();
  await expect(
    page.getByTestId('set-list').getByRole('button', { name: 'Set 1: 100 kg × 5 reps' }),
  ).toBeVisible();
  await page.goto('/#/settings');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save Backup' }).click();
  expect((await download).suggestedFilename()).toMatch(/^FitNotes_Backup_.*\.fitnotes$/);
  expect(violations).toEqual([]);
});

test('works offline after the first load (service worker)', async ({ page, context }) => {
  await openApp(page);
  await page.waitForFunction(() => navigator.serviceWorker?.controller !== null, null, { timeout: 30_000 });
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByText('Start New Workout').first()).toBeVisible({ timeout: 30_000 });
  await context.setOffline(false);
});

test('reminds about backups on Home and stops once one is saved', async ({ page }) => {
  // Pretend the last backup was three weeks ago.
  const threeWeeksAgo = new Date(Date.now() - 21 * 86_400_000).toISOString();
  await page.addInitScript((iso) => localStorage.setItem('workoutnotes.lastBackupAt', iso), threeWeeksAgo);
  await openApp(page);
  // An empty database is not worth nagging about.
  await expect(page.getByRole('status')).toHaveCount(0);
  await page.goto('/#/settings');
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Restore Backup…' }).click();
  await (await chooser).setFiles(FIXTURE);
  await page.getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(page.getByText('Backup restored')).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'OK' }).click();

  await page.goto('/#/workout/2026-09-08');
  await expect(page.getByText('Barbell Squat').first()).toBeVisible();
  const reminder = page.getByRole('status');
  await expect(reminder).toContainText('Last backup was 3 weeks ago.');
  await reminder.getByRole('button', { name: 'Back up' }).click();
  await expect(page).toHaveURL(/#\/settings$/);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save Backup' }).click();
  await download;
  await page.goto('/#/workout/2026-09-08');
  await expect(page.getByText('Barbell Squat').first()).toBeVisible();
  await expect(page.getByRole('status')).toHaveCount(0);
});

test('warns on every screen while saving fails and offers the backup until it works again', async ({
  page,
}) => {
  await openApp(page);
  // From now on every IndexedDB write fails, as when the device is out of space.
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    const w = window as unknown as { restorePut: () => void };
    IDBObjectStore.prototype.put = function () {
      throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    };
    w.restorePut = () => {
      IDBObjectStore.prototype.put = put;
    };
  });
  await page.getByRole('button', { name: 'Start New Workout' }).click();
  await page.getByRole('button', { name: 'Chest' }).click();
  await page.getByRole('button', { name: 'Flat Barbell Bench Press' }).first().click();
  await page.getByRole('textbox', { name: /^Weight/ }).fill('100');
  await page.getByRole('textbox', { name: 'Reps', exact: true }).fill('5');
  await page.getByTestId('save-set').click();
  const banner = page.getByRole('alert');
  await expect(banner).toContainText(
    'Changes are not being saved on this device (The quota has been exceeded.)',
  );
  // It follows the user to other screens; Settings > Storage says the same.
  await page.goto('/#/settings');
  await expect(banner).toBeVisible();
  await expect(page.getByText(/Last save failed: The quota has been exceeded\./)).toBeVisible();
  // The backup still carries the unsaved set.
  let download = page.waitForEvent('download');
  await banner.getByRole('button', { name: 'Save Backup' }).click();
  const sql = await loadSqlJs();
  const saved = new sql.Database(readFileSync(await (await download).path()));
  expect(saved.exec('SELECT COUNT(*) FROM training_log')[0]!.values[0]![0]).toBe(1);
  saved.close();
  await expect(banner).toBeVisible();
  // Once writes work again, the next backup's save goes through and the banner goes away.
  await page.evaluate(() => (window as unknown as { restorePut: () => void }).restorePut());
  download = page.waitForEvent('download');
  await banner.getByRole('button', { name: 'Save Backup' }).click();
  await download;
  await expect(page.getByRole('status')).toContainText('Saving to this device works again');
  await expect(banner).toHaveCount(0);
  await expect(page.getByText(/Last save failed/)).toHaveCount(0);
  await page.goto('/#/');
  await page.reload();
  await expect(page.getByRole('button', { name: /Flat Barbell Bench Press 100 kg × 5 reps/ })).toBeVisible({
    timeout: 30_000,
  });
});

test.describe('shared set editors', () => {
  /** Logs 100 kg × 5 reps of the bench press for today and stays on its Track tab. */
  async function logBenchSet(page: Page) {
    await openApp(page);
    await page.getByRole('button', { name: 'Start New Workout' }).click();
    await page.getByRole('button', { name: 'Chest' }).click();
    await page.getByRole('button', { name: 'Flat Barbell Bench Press' }).first().click();
    await page.getByRole('textbox', { name: /^Weight/ }).fill('100');
    await page.getByRole('textbox', { name: 'Reps', exact: true }).fill('5');
    await page.getByTestId('save-set').click();
    await expect(
      page.getByTestId('set-list').getByRole('button', { name: 'Set 1: 100 kg × 5 reps' }),
    ).toBeVisible();
  }

  test('Edit Sets and Copy Sets refuse malformed and negative values and keep the stored set', async ({
    page,
  }) => {
    await logBenchSet(page);
    await page.getByRole('tab', { name: 'History' }).click();
    const dialog = page.getByRole('dialog');
    const status = page.getByRole('status');
    const openDay = async (action: 'Edit Sets' | 'Copy Sets') => {
      await page.getByRole('button', { name: /Current$/ }).click();
      await dialog.getByRole('button', { name: action }).click();
    };
    await openDay('Edit Sets');
    await expect(dialog.getByText('Edit Sets', { exact: true })).toBeVisible();
    const weight = dialog.getByRole('textbox', { name: 'Weight' });
    await expect(weight).toHaveValue('100');
    // Malformed text: marked invalid, refused on Save, the dialog stays open.
    await weight.fill('not-a-number');
    await expect(weight).toHaveAttribute('aria-invalid', 'true');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(status).toHaveText('Please enter valid values');
    await expect(dialog.getByText('Edit Sets', { exact: true })).toBeVisible();
    // A negative number is refused the same way (the first toast has gone by then).
    await expect(status).toHaveCount(0);
    await weight.fill('-50');
    await expect(weight).toHaveAttribute('aria-invalid', 'true');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(status).toHaveText('Please enter valid values');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);
    // Nothing was written: the set is unchanged, also after a reload.
    await expect(page.getByRole('button', { name: 'Set 1: 100 kg × 5 reps' })).toBeVisible();
    await page.waitForTimeout(1200);
    await page.reload();
    await expect(page.getByRole('button', { name: 'Set 1: 100 kg × 5 reps' })).toBeVisible({
      timeout: 30_000,
    });
    // A decimal comma still saves.
    await openDay('Edit Sets');
    await weight.fill('82,5');
    await expect(weight).not.toHaveAttribute('aria-invalid', 'true');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(status).toHaveText('Sets updated');
    await expect(page.getByRole('button', { name: 'Set 1: 82.5 kg × 5 reps' })).toBeVisible();
    await page.waitForTimeout(1200);
    await page.reload();
    await expect(page.getByRole('button', { name: 'Set 1: 82.5 kg × 5 reps' })).toBeVisible({
      timeout: 30_000,
    });
    // Copy Sets: a negative rep count typed in the selection dialog is refused and nothing is copied.
    await expect(status).toHaveCount(0);
    await openDay('Copy Sets');
    await expect(dialog.getByText('Copy Sets', { exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: 'Edit', exact: true }).click();
    await dialog.getByRole('textbox', { name: 'Reps' }).fill('-5');
    await dialog.getByRole('button', { name: 'Copy', exact: true }).click();
    await expect(status).toHaveText('Please enter valid values');
    await expect(dialog.getByText('Copy Sets', { exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^Set 2:/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Set 1: 82.5 kg × 5 reps' })).toBeVisible();
  });

  test('the X in Edit Sets drops a set on Save, not on Cancel', async ({ page }) => {
    await logBenchSet(page);
    await page.getByRole('tab', { name: 'History' }).click();
    const dialog = page.getByRole('dialog');
    // A second set, copied from the first through the set popup.
    await page.getByRole('button', { name: 'Set 1: 100 kg × 5 reps' }).click();
    await dialog.getByRole('button', { name: 'Copy Set' }).click();
    await expect(page.getByRole('button', { name: 'Set 2: 100 kg × 5 reps' })).toBeVisible();
    // The day popup: totals and the best sets, then Edit Sets as a row.
    await page.getByRole('button', { name: /Current$/ }).click();
    await expect(dialog.getByText('Total Sets')).toBeVisible();
    await expect(dialog.getByText('2 sets')).toBeVisible();
    await expect(dialog.getByText('Max Volume')).toBeVisible();
    await dialog.getByRole('button', { name: 'Edit Sets' }).click();
    await expect(dialog.getByText('Edit Sets', { exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: 'Remove set 2' }).click();
    await expect(dialog.getByRole('button', { name: 'Remove set 2' })).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('button', { name: 'Set 2: 100 kg × 5 reps' })).toBeVisible();
    await page.getByRole('button', { name: /Current$/ }).click();
    await dialog.getByRole('button', { name: 'Edit Sets' }).click();
    await dialog.getByRole('button', { name: 'Remove set 2' }).click();
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('status')).toHaveText('Sets updated');
    await expect(page.getByRole('button', { name: 'Set 2: 100 kg × 5 reps' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Set 1: 100 kg × 5 reps' })).toBeVisible();
  });

  test('Edit Set steps the values like the Track tab, keeps the note and can delete the set', async ({
    page,
  }) => {
    await logBenchSet(page);
    await page.getByRole('tab', { name: 'History' }).click();
    const dialog = page.getByRole('dialog');
    const status = page.getByRole('status');
    // The set popup: quick stats, then Edit Set as a row.
    await page.getByRole('button', { name: 'Set 1: 100 kg × 5 reps' }).click();
    await expect(dialog.getByText('Estimated 1RM')).toBeVisible();
    await expect(dialog.getByText('Total Volume')).toBeVisible();
    await dialog.getByRole('button', { name: 'Edit Set' }).click();
    await expect(dialog.getByText('Edit Set', { exact: true })).toBeVisible();
    // The fields start from the set; the buttons step by the default 2.5 kg increment and by 1 rep.
    const weight = dialog.getByRole('textbox', { name: 'Weight (kg)' });
    const reps = dialog.getByRole('textbox', { name: 'Reps' });
    await expect(weight).toHaveValue('100');
    await expect(reps).toHaveValue('5');
    await dialog.getByRole('button', { name: 'Increase Weight (kg)' }).click();
    await expect(weight).toHaveValue('102.5');
    await dialog.getByRole('button', { name: 'Decrease Reps' }).click();
    await expect(reps).toHaveValue('4');
    await dialog.getByRole('textbox', { name: 'Notes' }).fill('Felt heavy');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(status).toHaveText('Set updated');
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Set 1: 102.5 kg × 4 reps' })).toBeVisible();
    await expect(page.getByText('Felt heavy')).toBeVisible();
    // A malformed weight is refused with the Track tab's toast and the dialog stays open.
    await page.getByRole('button', { name: 'Set 1: 102.5 kg × 4 reps' }).click();
    await dialog.getByRole('button', { name: 'Edit Set' }).click();
    await expect(dialog.getByRole('textbox', { name: 'Notes' })).toHaveValue('Felt heavy');
    await weight.fill('not-a-number');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(status).toHaveText('Please enter valid values');
    await expect(dialog.getByText('Edit Set', { exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('button', { name: 'Set 1: 102.5 kg × 4 reps' })).toBeVisible();
    // Delete removes the set (its only one, so the history is empty).
    await page.getByRole('button', { name: 'Set 1: 102.5 kg × 4 reps' }).click();
    await dialog.getByRole('button', { name: 'Edit Set' }).click();
    await dialog.getByRole('button', { name: 'Delete' }).click();
    await expect(status).toHaveText('Set deleted');
    await expect(page.getByText('No history yet')).toBeVisible();
  });

  test('a blank predefined set saves as 0 and Log All refuses a negative value', async ({ page }) => {
    await openApp(page);
    await page.goto('/#/routine/new');
    await page.getByLabel('Name').fill('PPL');
    await page.getByRole('button', { name: 'Save' }).last().click();
    await expect(page.getByText('Edit mode')).toBeVisible();
    await page.getByPlaceholder(/Day name/).fill('Push');
    await page.getByRole('button', { name: 'Create day' }).click();
    await page.getByRole('button', { name: 'Add exercise to day' }).click();
    await page.getByRole('button', { name: 'Chest' }).click();
    await page.getByRole('button', { name: 'Flat Barbell Bench Press' }).first().click();
    const dialog = page.getByRole('dialog');
    const status = page.getByRole('status');
    // A weight cleared to blank is the "copy from the previous workout" placeholder: stored as 0.
    await dialog.getByRole('button', { name: 'Add Set' }).click();
    await dialog.getByRole('textbox', { name: 'Weight' }).fill('');
    await dialog.getByRole('textbox', { name: 'Reps' }).fill('8');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByText('— × 8 reps')).toBeVisible();
    // A negative weight in the predefined sets editor is refused and the row keeps its 0.
    await page.getByRole('button', { name: /^Flat Barbell Bench Press/ }).click();
    await page.getByRole('menuitem', { name: 'Edit Predefined Sets' }).click();
    await dialog.getByRole('textbox', { name: 'Weight' }).fill('-60');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(status).toHaveText('Please enter valid values');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByText('— × 8 reps')).toBeVisible();
    // Log All: the same negative weight typed in the selection dialog is refused and nothing is logged.
    await page.goto('/#/routine/1');
    await page.getByRole('button', { name: 'Log All' }).first().click();
    await dialog.getByRole('button', { name: 'Edit', exact: true }).click();
    await dialog.getByRole('textbox', { name: 'Weight' }).fill('-60');
    await expect(status).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(status).toHaveText('Please enter valid values');
    await expect(dialog.getByText(/^Log "Push"/)).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await page.goto('/#/');
    await expect(page.getByText('Start New Workout').first()).toBeVisible();
    // Corrected, the set is logged with the typed weight.
    await page.goto('/#/routine/1');
    await page.getByRole('button', { name: 'Log All' }).first().click();
    await dialog.getByRole('button', { name: 'Edit', exact: true }).click();
    await dialog.getByRole('textbox', { name: 'Weight' }).fill('70');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(page).toHaveURL(/#\/$/);
    await expect(page.getByRole('button', { name: 'Flat Barbell Bench Press 70 kg × 8 reps' })).toBeVisible();
  });
});

test('Calendar scrolls backwards without programmatic scrollTop jumps and keeps its month on resize', async ({
  page,
}) => {
  await openApp(page);
  await restoreFixture(page);
  await page.goto('/#/calendar?date=2026-09-08');
  await expect(page.locator('.month-list section[data-month="2026-09"]')).toBeVisible();

  const readCalendar = () =>
    page.evaluate(() => {
      const list = document.querySelector<HTMLElement>('.month-list')!;
      const listRect = list.getBoundingClientRect();
      const sections = [...list.querySelectorAll<HTMLElement>('section[data-month]')];
      let topMonth: string | null = null;
      let topOffset = 0;
      for (const s of sections) {
        const r = s.getBoundingClientRect();
        if (r.bottom > listRect.top + 10) {
          topMonth = s.dataset.month ?? null;
          topOffset = Math.round(r.top - listRect.top);
          break;
        }
      }
      return {
        scrollTop: Math.round(list.scrollTop),
        scrollHeight: Math.round(list.scrollHeight),
        mountedCount: sections.length,
        topMonth,
        topOffset,
      };
    });

  // Initial mount aligns the requested month cleanly at the top and mounts only a bounded slice.
  await expect.poll(async () => (await readCalendar()).topMonth).toBe('2026-09');
  const initial = await readCalendar();
  expect(Math.abs(initial.topOffset)).toBeLessThanOrEqual(2);
  expect(initial.mountedCount).toBeLessThanOrEqual(16);

  // Spy on programmatic scrollTop writes during user scrolling: there must be none.
  await page.evaluate(() => {
    const list = document.querySelector<HTMLElement>('.month-list')!;
    const desc = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!;
    const w = window as unknown as { __scrollTopWrites: number };
    w.__scrollTopWrites = 0;
    Object.defineProperty(list, 'scrollTop', {
      configurable: true,
      get() {
        return desc.get!.call(this);
      },
      set(v: number) {
        w.__scrollTopWrites++;
        desc.set!.call(this, v);
      },
    });
  });

  // Scroll backwards ~2 years using mouse wheel: scrollTop must never be overwritten by JS and DOM stays bounded.
  const box = await page.locator('.month-list').boundingBox();
  if (!box) throw new Error('month-list not laid out');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let i = 0; i < 30; i++) {
    await page.mouse.wheel(0, -300);
    await page.waitForTimeout(16);
  }
  await page.waitForTimeout(200);
  const afterScroll = await readCalendar();
  expect(afterScroll.topMonth).toBeTruthy();
  expect(afterScroll.topMonth! < '2025-01').toBe(true);
  expect(afterScroll.topMonth! > '2024-01').toBe(true);
  expect(afterScroll.mountedCount).toBeLessThanOrEqual(16);
  const writesDuringScroll = await page.evaluate(
    () => (window as unknown as { __scrollTopWrites: number }).__scrollTopWrites,
  );
  expect(writesDuringScroll).toBe(0);

  // Rotating / resizing the viewport keeps the currently visible month anchored.
  const beforeResize = afterScroll.topMonth!;
  const prevSize = page.viewportSize()!;
  await page.setViewportSize({ width: 640, height: prevSize.height });
  await page.waitForTimeout(200);
  const afterResize = await readCalendar();
  expect(afterResize.topMonth).toBe(beforeResize);
  await page.setViewportSize(prevSize);
  await page.waitForTimeout(200);

  // At the 25-year top boundary, rapid frames near scrollTop=0 (like iOS momentum/rubber-band)
  // must not cascade backwards while scrolling is active, and once settled it extends smoothly
  // while keeping the visible month anchored.
  await page.evaluate(async () => {
    const list = document.querySelector<HTMLElement>('.month-list')!;
    const desc = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!;
    for (let f = 0; f < 10; f++) {
      desc.set!.call(list, Math.max(0, 450 - f * 50));
      list.dispatchEvent(new Event('scroll'));
      await new Promise((r) => requestAnimationFrame(r));
    }
  });
  const rightAfterEdgeBurst = await readCalendar();
  // Still at the 25-year boundary (2001-09), not cascaded back another decade.
  expect(rightAfterEdgeBurst.topMonth).toBe('2001-09');
  // Once settled (after idle > 200 ms), the boundary extends cleanly while staying on 2001-09.
  await expect.poll(async () => (await readCalendar()).scrollTop, { timeout: 2000 }).toBeGreaterThan(20_000);
  const afterSettle = await readCalendar();
  expect(afterSettle.topMonth).toBe('2001-09');

  // Tapping Today jumps back to the current month.
  await page.getByRole('button', { name: 'Today' }).click();
  const todayYm = await page.evaluate(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  });
  await expect.poll(async () => (await readCalendar()).topMonth).toBe(todayYm);

  // Move Workout's compact DatePickerDialog positions itself on the workout's month inside <dialog>.
  await page.goto('/#/workout/2026-09-08');
  await page.getByRole('button', { name: 'More options' }).click();
  await page.getByRole('menuitem', { name: 'Move Workout' }).click();
  const picker = page.getByRole('dialog');
  await expect(picker.getByRole('button', { name: '2026-09-08' })).toBeVisible();
  const pickerTop = await page.evaluate(() => {
    const list = document.querySelector<HTMLElement>('dialog[open] .month-list')!;
    const listRect = list.getBoundingClientRect();
    const s = list.querySelector<HTMLElement>('section[data-month="2026-09"]');
    return s ? Math.round(s.getBoundingClientRect().top - listRect.top) : null;
  });
  expect(pickerTop).not.toBeNull();
  expect(Math.abs(pickerTop!)).toBeLessThanOrEqual(2);
});
