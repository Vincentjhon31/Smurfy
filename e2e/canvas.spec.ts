// The canvas in the built app: cards, notes, groups, arrows, undo, focus, split view, and speed with many cards.
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { Sandbox, shot } from './launch';

const sandbox = new Sandbox();
const projectDir = join(sandbox.root, 'shop-api');
test.beforeAll(() => void mkdirSync(projectDir, { recursive: true }));
test.afterAll(() => sandbox.dispose());

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const cards = (page: Page, type = '') => page.locator(`.react-flow__node${type ? `-${type}` : ''}`);
const rendererErrors = () =>
  readFileSync(join(sandbox.dataDir, 'logs', 'main.log'), 'utf8')
    .split('\n')
    .filter((l) => l.includes('Renderer error'));

async function ask<T>(page: Page, channel: string, input: unknown = {}): Promise<T> {
  const result = (await page.evaluate(([c, i]) => window.smurfy.invoke(c as string, i), [channel, input])) as { ok: boolean; data: T; error?: string };
  if (!result.ok) throw new Error(result.error);
  return result.data;
}
async function centreOf(page: Page, locator: ReturnType<Page['locator']>) {
  const box = (await locator.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2, box };
}

test('lay out conversations and notes, group, undo, focus, split, and find it all again', async () => {
  let { app, page } = await sandbox.launch();
  await nav(page).getByRole('button', { name: 'New canvas' }).click();
  await page.getByRole('dialog').getByRole('textbox').fill('Checkout');
  await page.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByRole('heading', { name: 'An empty canvas' })).toBeVisible();

  // Double-click: a conversation, usable right there.
  const pane = page.locator('.react-flow__pane');
  const area = (await pane.boundingBox())!;
  await page.mouse.dblclick(area.x + 330, area.y + 330);
  const box = page.getByRole('textbox', { name: 'Message' });
  await box.fill('Plan the checkout');
  await box.press('Enter');
  await expect(cards(page, 'conversation').locator('.prose-msg')).toContainText('You said: Plan the checkout');
  await shot(page, '40-card');

  // A note, written and ticked.
  await page.mouse.click(area.x + area.width - 120, area.y + 200);
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.getByRole('menuitem', { name: 'New note' }).click();
  await page.getByRole('textbox', { name: 'Note' }).fill('# Steps\n- [ ] Rate limit\n- [x] Cart');
  await page.getByRole('textbox', { name: 'Note' }).press('Escape');
  let note = cards(page, 'note');
  await expect(note.getByRole('checkbox')).toHaveCount(2);
  await note.getByRole('checkbox').first().click();
  await expect(note.getByRole('checkbox').first()).toBeChecked();

  // No card covers another.
  const [a, b] = [await centreOf(page, cards(page, 'conversation')), await centreOf(page, note)];
  expect(Math.abs(a.x - b.x) >= (a.box.width + b.box.width) / 2 || Math.abs(a.y - b.y) >= (a.box.height + b.box.height) / 2).toBe(true);

  // Group both, move the group, and its cards come along.
  await page.mouse.click(area.x + area.width - 60, area.y + 120);
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Control+G');
  await page.getByRole('dialog').getByRole('textbox').fill('Payments');
  await page.getByRole('button', { name: 'Group', exact: true }).last().click();
  const group = cards(page, 'frame');
  await expect(group).toContainText('Payments');
  await page.mouse.wheel(0, -120); // away from under the toolbar
  await page.waitForTimeout(200);
  const before = await centreOf(page, note);
  const grip = await centreOf(page, group.getByRole('heading'));
  await page.mouse.move(grip.x, grip.y);
  await page.mouse.down();
  await page.mouse.move(grip.x + 60, grip.y + 45, { steps: 60 });
  await page.mouse.up();
  const after = await centreOf(page, note);
  expect(Math.abs(after.x - before.x - 60)).toBeLessThan(4);
  expect(Math.abs(after.y - before.y - 45)).toBeLessThan(4);
  await shot(page, '41-group');

  // Undo twice: the move, then the group. Redo brings the group back.
  await page.keyboard.press('Control+Z');
  expect(Math.round((await centreOf(page, note)).x - before.x)).toBe(0);
  await page.keyboard.press('Control+Z');
  await expect(group).toHaveCount(0);
  await page.keyboard.press('Control+Y');
  await expect(group).toHaveCount(1);

  // Focus: both fill the window. Esc goes back.
  await page.keyboard.press('Control+A');
  await page.keyboard.press('f');
  await expect(page.getByRole('region', { name: 'Focused card' })).toHaveCount(2);
  await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible();
  await shot(page, '42-focus');
  await page.getByRole('button', { name: /Back to/ }).click();
  await expect(group).toHaveCount(1);

  // Split view: the canvas on one side, the conversation in full on the other.
  await page.keyboard.press('Control+\\');
  await expect(page.getByRole('main', { name: 'Right half' })).toBeVisible();
  await nav(page).getByRole('button', { name: 'Plan the checkout' }).click();
  await expect(page.getByRole('main', { name: 'Right half' }).getByRole('heading', { name: 'Plan the checkout', level: 1 })).toBeVisible();
  await expect(page.getByRole('main', { name: 'Left half' }).locator('.react-flow')).toBeVisible();
  const half = (await page.getByRole('main', { name: 'Right half' }).boundingBox())!;
  const send = (await page.getByRole('main', { name: 'Right half' }).getByRole('button', { name: 'Send' }).boundingBox())!;
  expect(send.width).toBeGreaterThan(20);
  expect(send.x + send.width).toBeLessThan(half.x + half.width - 30);
  await shot(page, '43-split');

  // All of it is there after a restart.
  await page.waitForTimeout(700);
  await app.close();
  ({ app, page } = await sandbox.launch());
  const left = page.getByRole('main', { name: 'Left half' });
  note = cards(page, 'note');
  await expect(left.locator('.react-flow__node-frame')).toContainText('Payments');
  await page.getByRole('button', { name: 'Close the right half' }).click();
  await expect(page.getByRole('main')).toHaveCount(1);
  await page.getByRole('button', { name: 'Show everything' }).click();
  await expect(note.getByRole('checkbox').first()).toBeChecked();

  // Removing a card keeps the conversation.
  await cards(page, 'conversation').getByRole('button', { name: 'Actions for Plan the checkout' }).click();
  await page.locator('.react-flow').first().dispatchEvent('scroll'); // as happens by itself when a card opens
  await page.getByRole('menuitem', { name: 'Remove from canvas' }).click();
  await expect(cards(page, 'conversation')).toHaveCount(0);
  await expect(nav(page).getByRole('button', { name: 'Plan the checkout' })).toBeVisible();

  // Bring it back by dragging its row onto the canvas.
  const from = (await nav(page).getByRole('button', { name: 'Plan the checkout' }).boundingBox())!;
  const to = (await page.locator('.react-flow__pane').boundingBox())!;
  await page.mouse.move(from.x + 60, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 90, from.y + from.height / 2, { steps: 5 });
  await page.mouse.move(to.x + 700, to.y + 560, { steps: 25 });
  await page.waitForTimeout(150); // holds still for a moment, as a hand does
  await page.mouse.up();
  await expect(cards(page, 'conversation')).toHaveCount(1);
  expect(rendererErrors()).toEqual([]);
  await app.close();
});

test('stays smooth with 300 cards', async () => {
  const { app, page } = await sandbox.launch();
  const { id } = await ask<{ id: string }>(page, 'canvases.create', { name: 'Large', projectId: null });
  const elements: Record<string, unknown>[] = [];
  const edges: Record<string, unknown>[] = [];
  for (let i = 0; i < 300; i++) {
    const conversation = i % 3 === 0 ? await ask<{ id: string }>(page, 'conversations.create', { projectId: null, title: `Conversation ${i}` }) : null;
    const [w, h] = conversation ? [400, 460] : [260, 180];
    elements.push({ id: crypto.randomUUID(), kind: conversation ? 'conversation' : 'note', refId: conversation?.id ?? null, content: conversation ? '' : `## Note ${i}\n- [ ] one\n- [x] two\n\n${'Some text in this note. '.repeat(6)}`, color: null, x: (i % 20) * 460, y: Math.floor(i / 20) * 520, w, h, z: i, parentId: null });
    if (i > 0) edges.push({ id: crypto.randomUUID(), source: elements[i - 1]!.id, target: elements[i]!.id, sourceSide: 'right', targetSide: 'left', label: '' });
  }
  await ask(page, 'canvases.save', { id, elements, edges });
  await page.reload();
  await nav(page).getByRole('button', { name: 'Large' }).first().click();
  await expect(page.locator('.react-flow__node').first()).toBeVisible();

  const area = (await page.locator('.react-flow__pane').boundingBox())!;
  const middle = { x: area.x + area.width / 2, y: area.y + area.height / 2 };
  /** Frame times in ms while `act` runs. */
  async function measure(act: () => Promise<void>) {
    await page.evaluate(() => {
      const w = window as unknown as { frames: number[]; run: boolean };
      w.frames = [];
      w.run = true;
      let last = performance.now();
      const tick = (now: number) => {
        w.frames.push(now - last);
        last = now;
        if (w.run) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    await act();
    const frames = await page.evaluate(() => {
      const w = window as unknown as { frames: number[]; run: boolean };
      w.run = false;
      return w.frames.slice(1);
    });
    const sorted = [...frames].sort((x, y) => x - y);
    return { frames: frames.length, median: Math.round(sorted[Math.floor(sorted.length / 2)]!), p95: Math.round(sorted[Math.floor(sorted.length * 0.95)]!), worst: Math.round(sorted.at(-1)!) };
  }

  await page.mouse.move(middle.x, middle.y);
  const pan = await measure(async () => {
    for (let i = 0; i < 60; i++) {
      await page.mouse.wheel(i < 30 ? 90 : -90, 40);
      await page.waitForTimeout(16);
    }
  });
  const zoom = await measure(async () => {
    await page.keyboard.down('Control');
    for (let i = 0; i < 40; i++) {
      await page.mouse.wheel(0, i < 20 ? 120 : -120);
      await page.waitForTimeout(16);
    }
    await page.keyboard.up('Control');
  });
  await page.getByRole('button', { name: 'Show everything' }).click();
  await page.waitForTimeout(600);
  await shot(page, '44-many');
  expect(await page.locator('.react-flow__node').count()).toBe(300);
  const first = (await page.locator('.react-flow__node').nth(150).boundingBox())!;
  const drag = await measure(async () => {
    await page.mouse.move(first.x + first.width / 2, first.y + first.height / 2);
    await page.mouse.down();
    for (let i = 0; i < 40; i++) {
      await page.mouse.move(first.x + first.width / 2 + i * 4, first.y + first.height / 2 + i * 2);
      await page.waitForTimeout(16);
    }
    await page.mouse.up();
  });
  console.log(JSON.stringify({ pan, zoom, dragWithAllVisible: drag }));
  for (const m of [pan, zoom, drag]) expect(m.median).toBeLessThanOrEqual(34); // at least 30 frames a second, typically
  expect(rendererErrors()).toEqual([]);
  await app.close();
});
