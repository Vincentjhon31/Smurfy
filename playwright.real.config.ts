// For e2e/real.manual.ts only: it talks to the real Claude Code and uses a little of your plan.
import { defineConfig } from '@playwright/test';

export default defineConfig({ testDir: './e2e', testMatch: 'real.manual.ts', timeout: 300_000, workers: 1, reporter: [['list']] });
