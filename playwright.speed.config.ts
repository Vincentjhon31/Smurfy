// For e2e/speed.manual.ts only: measurements, not checks. It uses the stand-in for Claude Code.
import { defineConfig } from '@playwright/test';

export default defineConfig({ testDir: './e2e', testMatch: 'speed.manual.ts', timeout: 600_000, workers: 1, reporter: [['list']] });
