import { expect, test, vi } from 'vitest';

import {
  diagnostics,
  installDiagnostics,
} from '../../src/extension/diagnostics';
import { GitProcessFailure } from '../../src/extension/git/process-failure';
import { SourceControlModel } from '../../src/extension/source-control/model';

const flush = async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
};

test('diagnostic metadata correlates repositories without logging paths or error text', () => {
  const write = vi.fn();
  const installed = installDiagnostics(write);

  try {
    diagnostics.record('read.finished', {
      repositoryId: 'file:///secret/customer',
      requestId: 'private-search',
      elapsedMs: 12,
      outcome: 'error',
      error: new Error('token=secret-message'),
    });
    diagnostics.record('read.finished', {
      repositoryId: 'file:///secret/customer',
      outcome: 'success',
    });
    const logged = JSON.stringify(write.mock.calls);

    expect(logged).not.toMatch(/customer|private-search|token|secret-message/);
    const entries = write.mock.calls.map(([, value]) => JSON.parse(value));

    expect(entries[0].repository).toBe(entries[1].repository);
    expect(entries[0]).toMatchObject({
      event: 'read.finished',
      elapsedMs: 12,
      outcome: 'error',
      errorKind: 'Error',
    });
  } finally {
    installed.dispose();
  }

  diagnostics.record('read.finished', { outcome: 'success' });
  expect(write).toHaveBeenCalledTimes(2);
});

test('a broken diagnostic destination cannot break product operations', () => {
  const installed = installDiagnostics(() => {
    throw new Error('closed channel');
  });

  try {
    expect(() =>
      diagnostics.record('read.finished', { outcome: 'success' }),
    ).not.toThrow();
  } finally {
    installed.dispose();
  }
});

test('a diagnostic session retains only its newest 600 records in order', (t) => {
  const installed = installDiagnostics(() => {});
  const total = 5000;

  t.onTestFinished(() => installed.dispose());
  for (let generation = 1; generation <= total; generation++)
    diagnostics.record('read.started', { generation });
  const snapshot = diagnostics.snapshot();
  const lines = snapshot.text.split('\n');
  const entries = lines.filter((line) => line.includes('read.started'));

  expect(snapshot.count).toBe(600);
  expect(entries).toHaveLength(600);
  expect(lines[0]).toBe(`${total - 600} older entries omitted`);
  expect(entries[0]).toContain(`gen=${total - 599}`);
  expect(entries.at(-1)).toContain(`gen=${total}`);
  installed.dispose();
  diagnostics.record('read.started');
  expect(diagnostics.snapshot()).toEqual({ text: '', count: 0 });
});

test('subscribers receive the new sanitized record and can unsubscribe', (t) => {
  const installed = installDiagnostics(() => {});
  const broken = diagnostics.subscribe(() => {
    throw new Error('closed view');
  });
  const snapshots: string[] = [];
  const unsubscribe = diagnostics.subscribe(() => {
    snapshots.push(diagnostics.snapshot().text);
  });

  t.onTestFinished(() => {
    unsubscribe();
    broken();
    installed.dispose();
  });
  diagnostics.record('command.finished', {
    command: 'git https://user:token@example.test/repo',
    repositoryId: 'file:///private/project',
    requestId: 'private request',
    outcome: 'error',
    error: new GitProcessFailure(new Error('private cause'), {
      code: 128,
      signal: null,
      stdout: 'private stdout',
      stderr: 'private stderr',
    }),
  });
  unsubscribe();
  diagnostics.record('read.started');

  expect(snapshots).toHaveLength(1);
  expect(snapshots[0]).not.toMatch(/private|user:token|example\.test/);
  expect(snapshots[0]).toMatch(
    /ERROR {2}git other \(command\.finished\).*process=exit exit=128/,
  );
});

test('operation failures preserve public Git error codes and numeric exit status', (t) => {
  const installed = installDiagnostics(() => {});

  t.onTestFinished(() => installed.dispose());
  diagnostics.record('operation.failed', {
    area: 'log',
    action: 'delete-branch',
    outcome: 'error',
    error: new Error('private branch name', {
      cause: Object.assign(new Error('private command error'), {
        gitErrorCode: 'BranchNotFullyMerged',
        exitCode: 1,
        stdout: 'private file path',
      }),
    }),
  });
  diagnostics.record('operation.failed', {
    area: 'log',
    action: 'private action text',
    outcome: 'error',
    error: Object.assign(new Error('private command error'), {
      gitErrorCode: 'private dynamic code',
      exitCode: 'private dynamic exit code',
    }),
  });
  const { text } = diagnostics.snapshot();
  const [recognized, unrecognized] = text
    .split('\n')
    .filter((line) => line.includes('operation.failed'));

  expect(text).not.toContain('private');
  expect(recognized).toContain(
    'ERROR  delete-branch (operation.failed)  BranchNotFullyMerged exit=1',
  );
  expect(unrecognized).not.toMatch(/BranchNotFullyMerged|exit=/);
});

test('the report groups UTC dates and keeps timings and correlation in compact text', (t) => {
  const nativeOutput = vi.fn();
  const installed = installDiagnostics(nativeOutput);

  t.onTestFinished(() => {
    installed.dispose();
    vi.useRealTimers();
  });
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-02T23:59:59.900Z'));
  const context = {
    repositoryId: 'private repo',
    requestId: 'private request',
  };

  diagnostics.record('command.finished', {
    ...context,
    command: 'checkout',
    elapsedMs: 61,
    outcome: 'success',
  });
  vi.setSystemTime(new Date('2026-12-03T00:00:00.104Z'));
  diagnostics.record('operation.finished', {
    ...context,
    area: 'log',
    action: 'checkout',
    outcome: 'success',
    backend: 'cli',
    elapsedMs: 132,
    queueMs: 0,
    writeMs: 61,
    refreshMs: 71,
  });

  const { text, count } = diagnostics.snapshot();

  expect(count).toBe(2);
  expect(text).toMatch(
    /^2026-12-02 UTC\n23:59:59.900 {2}DEBUG {2}git checkout \(command\.finished\) {2}OK elapsed=61ms req=([0-9a-f]{12}) repo=([0-9a-f]{12})\n2026-12-03 UTC\n00:00:00.104 {2}INFO +checkout \(operation\.finished\) {2}OK elapsed=132ms queue=0ms write=61ms refresh=71ms backend=cli area=log req=\1 repo=\2$/,
  );
  expect(text).not.toMatch(/private|"timestamp"/);
  expect(JSON.parse(nativeOutput.mock.calls[1]?.[1])).toMatchObject({
    timestamp: '2026-12-03T00:00:00.104Z',
    action: 'checkout',
    elapsedMs: 132,
  });
});

test('draft persistence failures are deduplicated, recover, and never discard the current edit', async () => {
  const write = vi.fn();
  const installed = installDiagnostics(write);
  let broken = true;
  const stored: unknown[] = [];
  const model = new SourceControlModel({
    get: () => undefined,
    update: async (_key, value) => {
      if (broken) throw new Error('sensitive draft must not be logged');
      stored.push(value);
    },
  });

  try {
    model.setDraft('repo', 'first');
    await flush();
    model.setDraft('repo', 'second');
    await flush();
    expect(model.draft('repo')).toBe('second');
    expect(write).toHaveBeenCalledTimes(1);
    broken = false;
    model.setDraft('repo', 'latest');
    await flush();
    expect(stored.at(-1)).toEqual([
      { repositoryId: 'repo', message: 'latest' },
    ]);
    expect(write).toHaveBeenCalledTimes(2);
    broken = true;
    model.setDraft('repo', 'after recovery');
    await flush();
    expect(write).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(write.mock.calls)).not.toMatch(
      /sensitive|first|second|latest|after recovery/,
    );
  } finally {
    installed.dispose();
  }
});
