// Workflows, run for real with the stand-in for Claude Code and real commands.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { WorkflowLink, WorkflowStep } from '@shared/types';
import { after, before, featureTemplate, hasCircle, inOrder, mayLink, newStep, problems } from '@shared/workflow';
import { createHandlers, type Handlers } from '../src/main/services';
import { CONTINUE } from '../src/main/services/handover';
import { workflowRuns } from '../src/main/db/schema';
import { createTestApp, setUpFakeClaude, waitFor, type TestApp } from './helpers';

let app: TestApp;
let fake: ReturnType<typeof setUpFakeClaude>;
let call: Handlers;
let folder: string;
let projectId: string;
const savedEnv = { ...process.env };

beforeEach(async () => {
  app = createTestApp();
  fake = setUpFakeClaude(app.dir);
  call = createHandlers(app.services, app.ctx, { appInfo: () => ({}) as never, openDataFolder: async () => undefined, openLicenses: async () => undefined, backup: async () => ({ at: 0 }), updates: {} as never, applySettings: () => undefined, browser: {} as never });
  folder = join(app.dir, 'shop');
  mkdirSync(folder);
  writeFileSync(join(folder, 'existing.txt'), 'one\n');
  await app.services.accounts.refresh();
  projectId = (await app.services.projects.create('Shop', folder)).id;
});
afterEach(async () => {
  app.services.workflowRuns.killAll();
  app.services.runner.killAll();
  await app.services.runner.idle();
  await new Promise((r) => setTimeout(r, 100));
  app.services.bridge.stop();
  app.close();
  process.env = { ...savedEnv };
});

const agent = (title: string, instructions: string, patch: Partial<WorkflowStep> = {}) => newStep('agent', { title, instructions, onFail: { retries: 0, then: 'stop', backTo: null, backTimes: 2 }, ...patch });
const command = (title: string, instructions: string, patch: Partial<WorkflowStep> = {}) => newStep('command', { title, instructions, askFirst: false, ...patch });
const link = (a: WorkflowStep, b: WorkflowStep): WorkflowLink => ({ id: crypto.randomUUID(), source: a.id, target: b.id });
const chain = (...steps: WorkflowStep[]) => steps.slice(1).map((s, i) => link(steps[i]!, s));

function make(steps: WorkflowStep[], links = chain(...steps)): string {
  const { id } = app.services.workflows.create('Flow', projectId, 'empty');
  app.services.workflows.save(id, steps, links);
  return id;
}
function run(steps: WorkflowStep[], links?: WorkflowLink[], input = 'Add a wishlist'): string {
  return app.services.workflowRuns.start(make(steps, links), input).id;
}
const open = (runId: string) => app.services.workflowRuns.open(runId);
const at = (runId: string, step: WorkflowStep) => open(runId).states.find((s) => s.stepId === step.id)!;
const states = (runId: string, ...steps: WorkflowStep[]) => steps.map((s) => at(runId, s).state);
const ended = (runId: string) => waitFor(() => open(runId).run.state !== 'running', 'the run to end', 40_000);
const reaches = (runId: string, step: WorkflowStep, state: string) => waitFor(() => at(runId, step).state === state, `${step.title} to be ${state} (it is ${at(runId, step).state}: ${at(runId, step).note})`, 20_000);
const prompts = (step: string) => fake.runs().filter((r) => r.prompt.includes(`You do one step, “${step}”`)).map((r) => r.prompt);

describe('the order of steps', () => {
  const [a, b, c, d] = ['A', 'B', 'C', 'D'].map((t, i) => agent(t, 'x', { y: i })) as [WorkflowStep, WorkflowStep, WorkflowStep, WorkflowStep];

  it('knows what comes before and after, and refuses circles', () => {
    const links = [link(a, b), link(b, c), link(a, d)];
    expect([...before(c.id, links)].sort()).toEqual([a.id, b.id].sort());
    expect([...after(a.id, links)].sort()).toEqual([b.id, c.id, d.id].sort());
    expect(mayLink(c.id, a.id, links)).toBe(false);
    expect(mayLink(a.id, a.id, links)).toBe(false);
    expect(mayLink(a.id, b.id, links)).toBe(false);
    expect(mayLink(d.id, c.id, links)).toBe(true);
    expect(hasCircle(links)).toBe(false);
    expect(hasCircle([...links, link(c, a)])).toBe(true);
    expect(inOrder([c, d, b, a], [link(d, a), link(a, b), link(b, c)]).map((s) => s.title)).toEqual(['D', 'A', 'B', 'C']);
  });

  it('says what is missing', () => {
    const empty = agent('Empty', '');
    const reader = agent('Reader', 'x', { checks: [{ type: 'changes' }, { type: 'file', path: ' ' }] });
    const back = agent('Back', 'x', { onFail: { retries: 0, then: 'back', backTo: reader.id, backTimes: 1 } });
    expect(problems([], [])).toHaveLength(1);
    expect(problems([empty, reader, back], []).map((p) => p.message)).toEqual([
      '“Empty” needs instructions.',
      '“Reader” must change files, but may only read them.',
      '“Reader” checks for a file, but none is named.',
      '“Back” sends work back, but not to a step before it.',
    ]);
    expect(problems([a, back, reader], [link(reader, back)]).map((p) => p.stepId)).toEqual([reader.id, reader.id]);
    const template = featureTemplate();
    expect(problems(template.steps, template.links)).toEqual([]);
  });
});

describe('saving', () => {
  it('keeps everything, refuses circles, and cannot be half saved', () => {
    const { steps, links } = featureTemplate();
    const id = make(steps, links);
    expect(app.services.workflows.open(id)).toMatchObject({ steps, links: expect.arrayContaining(links) });
    expect(() => app.services.workflows.save(id, steps, [...links, link(steps[4]!, steps[0]!)])).toThrow(/circle/);
    expect(app.services.workflows.open(id).links).toHaveLength(4);
    // The same step ids in a second workflow don't touch the first.
    const second = make(steps.slice(0, 1), []);
    expect(app.services.workflows.open(id).steps).toHaveLength(5);
    app.services.workflows.remove(second);
    expect(app.services.workflows.list()).toMatchObject([{ id, stepCount: 5, lastRun: null }]);
  });
});

describe('running', () => {
  it('stops a five-step workflow at the condition that fails', async () => {
    const steps = [
      agent('Plan', '[finish] plan it'),
      agent('Backend', '[edit] [finish]', { permissionMode: 'edit-files' }),
      agent('Frontend', 'Forget to confirm'),
      command('Tests', 'echo run> tests-ran.txt'),
      newStep('approval', { title: 'Review' }),
    ];
    const id = run(steps);
    await ended(id);
    expect(states(id, ...steps)).toEqual(['done', 'done', 'failed', 'pending', 'pending']);
    expect(open(id).run).toMatchObject({ state: 'failed', error: "Frontend: The agent didn't confirm that the step is complete." });
    expect(existsSync(join(folder, 'tests-ran.txt'))).toBe(false);
    expect(prompts('Frontend')).toHaveLength(1);
    expect(app.notified).toContain('“Flow” stopped');
  });

  it('passes the requirement and the reports along, and ends when everything is done', async () => {
    const steps = [agent('Plan', '[finish] Use two tables'), agent('Backend', '[edit] [finish]', { permissionMode: 'edit-files', checks: [{ type: 'confirmed' }, { type: 'changes' }, { type: 'file', path: 'feature.txt' }] }), agent('Docs', '[finish]')];
    const id = run(steps, undefined, 'Add a wishlist');
    await ended(id);
    expect(open(id).run).toMatchObject({ state: 'done', error: null });
    const [backend] = prompts('Backend');
    expect(backend).toContain('<requirement>\nAdd a wishlist\n</requirement>');
    expect(backend).toMatch(/<report step="Plan">\nYou said: \*\*\[finish\] Use two tables/);
    expect(prompts('Docs')[0]).toContain('- feature.txt (new)');
    // Each agent is an ordinary conversation in the project, with only the rights its step has.
    const c = app.services.conversations.get(at(id, steps[0]!).conversationId!);
    expect(c).toMatchObject({ projectId, title: 'Plan (Flow)', permissionMode: 'read-only' });
    expect(app.services.conversations.listMessages(c.id)[0]!.meta.auto).toBe(true);
  });

  it('starts a step only when every step before it is done, and lets readers work side by side', async () => {
    const [a, b, c] = [agent('A', '[finish] [brief]'), agent('B', '[finish]', { x: 300 }), agent('C', '[finish]', { y: 200 })];
    const id = run([a, b, c], [link(a, c), link(b, c)]);
    await reaches(id, b, 'done');
    expect(states(id, a, c)).toEqual(['running', 'pending']);
    await ended(id);
    expect(open(id).run.state).toBe('done');
    expect(prompts('C')[0]).toMatch(/<report step="A">[\s\S]*<report step="B">/);
  });

  it('never lets two steps change the same folder at once', async () => {
    const [a, b] = [agent('A', '[edit] [finish] [brief]', { permissionMode: 'edit-files' }), agent('B', '[edit] [finish]', { permissionMode: 'edit-files', x: 1 })];
    const c = command('C', 'echo hi', { x: 2 });
    const id = run([a, b, c], []);
    await reaches(id, a, 'running');
    expect(at(id, b)).toMatchObject({ state: 'pending', note: expect.stringContaining('Waits until nobody else') });
    expect(at(id, c).state).toBe('pending');
    await ended(id);
    expect(states(id, a, b, c)).toEqual(['done', 'done', 'done']);
    expect(at(id, b).startedAt!).toBeGreaterThanOrEqual(at(id, a).finishedAt!);
    expect(at(id, c).startedAt! >= at(id, b).finishedAt! || at(id, b).startedAt! >= at(id, c).finishedAt!).toBe(true);
  });

  it('refuses to start twice, without a project, or with something missing', async () => {
    const id = make([agent('A', '[finish] [brief]')]);
    const first = app.services.workflowRuns.start(id, '');
    expect(() => app.services.workflowRuns.start(id, '')).toThrow(/already running/);
    expect(() => call['workflows.remove']({ id })).toThrow(/Stop it first/);
    expect(() => call['projects.remove']({ id: projectId })).toThrow(/Stop it first|Stop it/);
    await app.services.workflowRuns.stop(first.id);
    expect(() => app.services.workflowRuns.start(make([agent('A', ' ')]), '')).toThrow(/needs instructions/);
    app.services.workflows.update(id, { projectId: null });
    expect(() => app.services.workflowRuns.start(id, '')).toThrow(/Choose a project/);
  });

  it('is not disturbed by changes to the workflow, and an agent in it cannot hand out tasks', async () => {
    const a = agent('A', '[finish] [brief]');
    const id = run([a]);
    await reaches(id, a, 'running');
    expect(app.services.workflowRuns.toolsFor(at(id, a).conversationId!)!.map((t) => t.name)).toEqual(['finish_step']);
    app.services.workflows.save(open(id).run.workflowId, [], []);
    await ended(id);
    expect(open(id)).toMatchObject({ run: { state: 'done' }, steps: [{ title: 'A' }] });
    expect(app.services.workflowRuns.toolsFor(at(id, a).conversationId!)).toBeNull(); // an ordinary conversation again
  });
});

describe('conditions and errors', () => {
  it('tries again in the same conversation, with the reason', async () => {
    const a = agent('A', '[finishlater]', { onFail: { retries: 1, then: 'stop', backTo: null, backTimes: 1 } });
    const id = run([a]);
    await ended(id);
    expect(at(id, a)).toMatchObject({ state: 'done', attempts: 1 });
    const [, second] = prompts('A');
    expect(second).toContain("Your last attempt was not accepted: The agent says it isn't complete: The login test fails");
    expect(app.services.conversations.listMessages(at(id, a).conversationId!).filter((m) => m.role === 'assistant')).toHaveLength(2);
  });

  it('checks the words, files and changes of a result', async () => {
    const cases: [string, Partial<WorkflowStep>, string | null][] = [
      ['[say: ALL GREEN]', { checks: [{ type: 'contains', text: 'all green' }] }, null],
      ['hello', { checks: [{ type: 'contains', text: 'ALL GREEN' }] }, 'doesn\'t contain “ALL GREEN”'],
      ['hello', { checks: [{ type: 'file', path: 'nothing.txt' }] }, "nothing.txt doesn't exist"],
      ['hello', { checks: [{ type: 'file', path: '../fake-home/fake-login.json' }] }, "doesn't exist"], // outside the project
      ['hello', { checks: [{ type: 'changes' }], permissionMode: 'edit-files' }, 'No files were changed'],
      ['[unfinished]', {}, 'The login test fails'],
    ];
    for (const [text, patch, expected] of cases) {
      const a = agent('A', text, patch);
      const id = run([a]);
      await ended(id);
      expect(open(id).run.state, text).toBe(expected ? 'failed' : 'done');
      if (expected) expect(at(id, a).note).toContain(expected);
    }
  });

  it('sends work back to an earlier step, with the output, as often as allowed', async () => {
    writeFileSync(join(folder, 'test.cjs'), `const fs = require('fs'); const n = Number(fs.existsSync('n') ? fs.readFileSync('n', 'utf8') : 0) + 1; fs.writeFileSync('n', String(n)); console.log('run ' + n + ': cart total is wrong'); process.exit(n < 3 ? 1 : 0);`);
    const a = agent('Backend', '[finish] fix it', { permissionMode: 'edit-files' });
    const b = agent('Between', '[finish]');
    const back = (backTimes: number) => command('Tests', `"${process.execPath}" test.cjs`, { onFail: { retries: 0, then: 'back', backTo: a.id, backTimes } });
    let t = back(2);
    let id = run([a, b, t]);
    await ended(id);
    expect(open(id).run.state).toBe('done');
    expect(at(id, t)).toMatchObject({ sentBack: 2, output: 'run 3: cart total is wrong' });
    expect(prompts('Backend')).toHaveLength(3);
    expect(prompts('Backend')[1]).toMatch(/The step “Tests” sent this work back: It ended with code 1\.[\s\S]*run 1: cart total is wrong/);
    expect(prompts('Between')[1]).toContain('An earlier step was done again');

    rmSync(join(folder, 'n'));
    t = back(1);
    id = run([a, b, t]);
    await ended(id);
    expect(open(id).run).toMatchObject({ state: 'failed', error: 'Tests: It ended with code 1. It was sent back once already.' });
  });

  it('goes on in spite of a failure, if told to, and says so to the next step', async () => {
    const a = command('Lint', 'exit 3', { onFail: { retries: 2, then: 'continue', backTo: null, backTimes: 1 } });
    const b = agent('B', '[finish]');
    const id = run([command('Say', 'echo lint first'), a, b]);
    await ended(id);
    expect(open(id).run.state).toBe('done');
    expect(at(id, a)).toMatchObject({ state: 'ignored', attempts: 2, note: 'It ended with code 3.' });
    expect(at(id, b).state).toBe('done');
  });

  it('lets parallel work finish when another step fails, but starts nothing new', async () => {
    const [a, b, c] = [agent('A', '[finish] [brief]'), command('B', 'exit 1'), agent('C', '[finish]')];
    const [d, e] = [agent('D', '[finish]'), agent('E', '[finish]')]; // E could start while A is still working
    const id = run([a, b, c, d, e], [link(a, c), link(d, e)]);
    await reaches(id, b, 'failed');
    expect(open(id).run.state).toBe('running');
    await reaches(id, d, 'done');
    expect(states(id, a, e)).toEqual(['running', 'pending']);
    await ended(id);
    expect(states(id, a, b, c, d, e)).toEqual(['done', 'failed', 'pending', 'done', 'pending']);
  });

  it('does not retry what only the user can fix', async () => {
    rmSync(join(fake.home, 'fake-login.json'));
    const a = agent('A', '[finish]', { onFail: { retries: 5, then: 'continue', backTo: null, backTimes: 1 } });
    const id = run([a]);
    await ended(id);
    expect(open(id).run.state).toBe('failed');
    expect(prompts('A').length).toBeLessThanOrEqual(1);
  });

  it('gives up after sixty starts', async () => {
    const a = command('A', 'exit 1', { onFail: { retries: 5, then: 'stop', backTo: null, backTimes: 1 } });
    const id = run([command('First', 'ping -n 2 127.0.0.1 >nul'), a]);
    app.ctx.db.update(workflowRuns).set({ starts: 57 }).run();
    await ended(id);
    expect(open(id).run.error).toContain('already started 60 agents and commands');
  });
});

describe('commands', () => {
  it('run in the project folder exactly as typed, and their errors are kept', async () => {
    const a = command('A', 'echo "two words" & cd & echo oops 1>&2 & set SMURFY & exit 0');
    const id = run([a]);
    await ended(id);
    const out = at(id, a).output!;
    expect(out).toContain('"two words"');
    expect(out.toLowerCase()).toContain('\\shop');
    expect(out).toContain('oops');
    expect(out).not.toContain('SMURFY_FAKE');
  });

  it('end with everything they started when the workflow is stopped', async () => {
    writeFileSync(join(folder, 'serve.cjs'), `require('fs').writeFileSync('pid.txt', String(process.pid)); console.log('up'); setInterval(() => {}, 1000)`);
    const a = command('A', `"${process.execPath}" serve.cjs`);
    const id = run([a]);
    await waitFor(() => existsSync(join(folder, 'pid.txt')) && readFileSync(join(folder, 'pid.txt'), 'utf8') !== '', 'the program');
    await waitFor(() => at(id, a).output === 'up', 'its output while it runs');
    const pid = Number(readFileSync(join(folder, 'pid.txt'), 'utf8'));
    await app.services.workflowRuns.stop(id);
    expect(open(id).run.state).toBe('stopped');
    await waitFor(() => {
      try {
        process.kill(pid, 0);
        return false;
      } catch {
        return true;
      }
    }, 'it to end');
    expect(at(id, a)).toMatchObject({ state: 'stopped' });
  });
});

describe('the user decides', () => {
  it('asks before a command that was not switched to run by itself, and runs it only after a yes', async () => {
    const a = command('Deploy', 'echo live> live.txt', { askFirst: true });
    const id = run([a, agent('B', '[finish]')]);
    expect(at(id, a).state).toBe('asking');
    expect(app.services.workflowRuns.questions()).toMatchObject([{ runId: id, kind: 'start', question: 'Run this command?', detail: 'echo live> live.txt', canSendBack: false }]);
    expect(app.notified).toContain('“Flow” needs you: Deploy');
    await new Promise((r) => setTimeout(r, 300));
    expect(existsSync(join(folder, 'live.txt'))).toBe(false);
    call['workflows.answer']({ runId: id, stepId: a.id, decision: 'approve', note: '' });
    await ended(id);
    expect(existsSync(join(folder, 'live.txt'))).toBe(true);
    expect(open(id).run.state).toBe('done');
    expect(() => call['workflows.answer']({ runId: id, stepId: a.id, decision: 'approve', note: '' })).toThrow(/no longer waiting/);
  });

  it('a no stops the workflow, and nothing after it runs', async () => {
    const [a, b] = [command('Deploy', 'echo live> live.txt', { askFirst: true }), agent('B', '[finish]')];
    const id = run([a, b]);
    call['workflows.answer']({ runId: id, stepId: a.id, decision: 'stop', note: 'Not today' });
    expect(open(id).run).toMatchObject({ state: 'stopped', error: 'Deploy: You stopped it here. Not today' });
    expect(states(id, a, b)).toEqual(['stopped', 'pending']);
    expect(existsSync(join(folder, 'live.txt'))).toBe(false);
  });

  it('can ask for changes to a result, or send work back from a review', async () => {
    const a = agent('Draft', '[finish]', { checks: [{ type: 'confirmed' }, { type: 'approval' }] });
    const b = newStep('approval', { title: 'Review', onFail: { retries: 0, then: 'back', backTo: a.id, backTimes: 1 } });
    const c = agent('C', '[finish]');
    const id = run([a, b, c]);
    const tell = (step: WorkflowStep, decision: 'approve' | 'rework', note = '') => call['workflows.answer']({ runId: id, stepId: step.id, decision, note });
    await reaches(id, a, 'review');
    expect(at(id, b).state).toBe('pending');
    expect(() => tell(a, 'rework')).toThrow(/Say what/);
    tell(a, 'rework', 'Shorter please');
    await waitFor(() => prompts('Draft').length === 2, 'the second draft');
    expect(prompts('Draft')[1]).toContain('wants changes: Shorter please');
    await reaches(id, a, 'review');
    tell(a, 'approve');
    await reaches(id, b, 'review');
    for (const word of ['Blue', 'Green']) {
      // Their own decision has no limit, unlike automatic ones.
      tell(b, 'rework', word);
      await reaches(id, a, 'review');
      tell(a, 'approve');
      await reaches(id, b, 'review');
    }
    expect(prompts('Draft').at(-1)).toContain('“Review” sent this work back: The user wants changes: Green');
    tell(b, 'approve', 'Ship it');
    await ended(id);
    expect(prompts('C')[0]).toContain('The user approved it. They said: Ship it');
  });
});

describe('stopping, limits and restarts', () => {
  it('stops its agents, and resumes where it was', async () => {
    const [a, b, c] = [agent('A', '[finish]'), agent('B', '[finish] [brief]'), agent('C', '[finish]')];
    const id = run([a, b, c]);
    await waitFor(() => app.services.runner.progress(at(id, b).conversationId ?? '')?.starting === false, 'B to write');
    await app.services.workflowRuns.stop(id);
    expect(app.services.runner.activeCount()).toBe(0);
    expect(states(id, a, b, c)).toEqual(['done', 'stopped', 'pending']);
    app.services.workflowRuns.resume(id);
    await ended(id);
    expect(open(id).run.state).toBe('done');
    expect(prompts('A')).toHaveLength(1);
    expect(prompts('B')[1]).toContain('This step was not finished before. You stopped the workflow.');
  });

  it('stopping one agent in its conversation stops the workflow there', async () => {
    const [a, b] = [agent('A', '[finish] [brief]'), agent('B', '[finish]')];
    const id = run([a, b]);
    await waitFor(() => app.services.runner.progress(at(id, a).conversationId ?? '')?.starting === false, 'A to write');
    await call['conversations.stop']({ id: at(id, a).conversationId! });
    await ended(id);
    expect(open(id).run).toMatchObject({ state: 'stopped', error: 'A: You stopped this agent.' });
    expect(at(id, b).state).toBe('pending');
  });

  it('waits at a plan limit, and goes on when its conversation does', async () => {
    const [a, b] = [agent('A', '[limit]', { checks: [], onFail: { retries: 3, then: 'continue', backTo: null, backTimes: 1 } }), agent('B', '[finish]')];
    const id = run([a, b]);
    await reaches(id, a, 'limit');
    expect(open(id).run.state).toBe('running');
    expect(prompts('A')).toHaveLength(1); // not retried: that would hit the same wall
    await app.services.runner.send(at(id, a).conversationId!, CONTINUE);
    await ended(id);
    expect(states(id, a, b)).toEqual(['done', 'done']);
  });

  it('after a crash starts nothing by itself, keeps questions open, and can be resumed', async () => {
    const [a, b] = [agent('A', '[finish] [brief]'), agent('B', '[finish]')];
    const asking = command('Ask', 'echo x', { askFirst: true });
    const first = run([a, b]);
    const second = run([asking]);
    await reaches(first, a, 'running');
    app.services.workflowRuns.recover(); // what the next start of the app does
    expect(open(first).run).toMatchObject({ state: 'stopped', error: 'Smurfy closed while it was running.' });
    expect(states(first, a, b)).toEqual(['stopped', 'pending']);
    expect(open(second).run.state).toBe('running');
    expect(app.services.workflowRuns.questions()).toHaveLength(1);
    await app.services.runner.idle();
    expect(at(first, b).state).toBe('pending');
    app.services.workflowRuns.resume(first);
    await ended(first);
    expect(open(first).run).toMatchObject({ state: 'done', error: null });
  });
});
