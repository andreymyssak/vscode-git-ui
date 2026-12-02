import { execFileSync } from 'node:child_process';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, normalize } from 'node:path';

import { expect, onTestFinished, test } from 'vitest';

import { prepareForcePush } from '../../src/extension/git/source-control/prepared-force-push';
import { createRepositoryAccess } from '../../src/extension/git/source-control/repository';
import { gitFixtureEnvironment } from '../fixtures/git-environment';
import { createSquashFixture } from '../fixtures/squash-repository';

async function forcePushFixture(remoteRef = 'refs/heads/review/main') {
  const fixture = await createSquashFixture();
  const repository = fixture.access.repository('fixture');
  const repositories = createRepositoryAccess({
    ...fixture.access,
    api: {
      ...fixture.access.api,
      onDidCloseRepository: () => ({ dispose() {} }),
      onDidOpenRepository: () => ({ dispose() {} }),
    },
    repositories: () => [
      {
        id: 'fixture',
        label: 'Fixture',
        rootUri: repository.rootUri.toString(),
        branch: 'main',
        headSha: fixture.c,
      },
    ],
  });

  onTestFinished(async () => {
    repositories.dispose();
    await fixture.dispose();
  });

  const confirmed = join(fixture.directory, 'confirmed.git');
  const tip = async (remote: string) =>
    (
      await fixture.runGit(['--git-dir', remote, 'rev-parse', remoteRef])
    ).trim();

  await fixture.runGit(['init', '--bare', confirmed]);
  await fixture.runGit(['remote', 'add', 'origin', confirmed]);
  await fixture.runGit(['push', '-u', 'origin', `main:${remoteRef}`]);

  return {
    ...fixture,
    confirmed,
    tip,
    prepare: () => prepareForcePush(repositories.lease('fixture'), 'fixture'),
  };
}

test('Force Push uses the confirmed destination after a late remote and URL rewrite change', async () => {
  const f = await forcePushFixture();
  const switched = join(f.directory, 'switched.git');

  await f.runGit(['init', '--bare', switched]);
  await f.runGit(['push', switched, 'main:refs/heads/review/main']);
  await f.runGit(['remote', 'add', 'switched', switched]);
  await f.runGit(['reset', '--hard', f.b]);
  const prepared = await f.prepare();
  let checks = 0;
  const git = (...args: string[]) =>
    execFileSync('git', args, {
      cwd: f.root,
      env: gitFixtureEnvironment({
        GIT_CONFIG_GLOBAL: join(f.directory, 'gitconfig'),
        GIT_CONFIG_NOSYSTEM: '1',
      }),
    });

  await prepared.write(() => {
    if (++checks !== 2) return;
    // Reconfigure after validation and before the push process reads config.
    git('remote', 'set-url', '--push', 'origin', switched);
    git('config', 'remotes.origin', 'switched');
    git('config', `url.${switched}.insteadOf`, f.confirmed);
    git('config', `url.${switched}.pushInsteadOf`, f.confirmed);
  });

  expect(checks).toBe(2);
  expect(await f.tip(f.confirmed)).toBe(f.b);
  expect(await f.tip(switched)).toBe(f.c);
});

test('Force Push updates the tracking ref for a leading-dash upstream and runs the pre-push hook', async () => {
  const remoteRef = 'refs/heads/-review';
  const trackingRef = 'refs/remotes/origin/-review';
  const f = await forcePushFixture(remoteRef);
  const hook = join(f.root, '.git', 'hooks', 'pre-push');

  await writeFile(
    hook,
    [
      '#!/bin/sh',
      'printf "%s\\n" "$1" "$2" > .git/push-hook',
      'cat >> .git/push-hook',
      'if [ "$1" = origin ] && [ -f .git/reject-force-push ]; then exit 1; fi',
      '',
    ].join('\n'),
    {
      mode: 0o755,
    },
  );
  await f.runGit(['config', 'push.followTags', 'true']);
  await f.runGit(['config', 'remote.origin.mirror', 'true']);
  await f.runGit(['tag', '-m', 'Local tag', 'local-tag', f.b]);
  await f.runGit(['reset', '--hard', f.b]);
  const prepared = await f.prepare();

  await prepared.write(() => {});

  expect((await f.runGit(['rev-parse', trackingRef])).trim()).toBe(f.b);
  const refs = await f.runGit(['--git-dir', f.confirmed, 'show-ref']);

  expect(refs.trim()).toBe(`${f.b} ${remoteRef}`);
  const [hookRemote, hookDestination, refUpdate] = (
    await readFile(join(f.root, '.git', 'push-hook'), 'utf8')
  )
    .trim()
    .split(/\r?\n/);

  expect(hookRemote).toBe('origin');
  expect(normalize(hookDestination ?? '')).toBe(normalize(f.confirmed));
  expect(refUpdate).toBe(`${f.b} ${f.b} ${remoteRef} ${f.c}`);

  await f.runGit(['reset', '--hard', f.a]);
  await writeFile(join(f.root, '.git', 'reject-force-push'), '');
  await expect((await f.prepare()).write(() => {})).rejects.toThrow(
    'Could not force-push',
  );
  expect(await f.tip(f.confirmed)).toBe(f.b);
  await rm(join(f.root, '.git', 'reject-force-push'));
  // A subsequent Force Push can use the refreshed lease without a fetch.
  await (await f.prepare()).write(() => {});
  expect(await f.tip(f.confirmed)).toBe(f.a);
});

test('Force Push refuses a config-defined pre-push hook before proceeding', async () => {
  const f = await forcePushFixture();

  await f.runGit(['config', 'hook.review.event', 'pre-push']);
  await f.runGit(['config', 'hook.review.command', 'exit 1']);
  await expect(f.prepare()).rejects.toThrow('config-defined pre-push hook');
  expect(await f.tip(f.confirmed)).toBe(f.c);
});

test('Force Push uses Git credential helpers and keeps URL details out of transport errors', async () => {
  const f = await forcePushFixture();
  const expectedAuth = `Basic ${Buffer.from('fixture:dummy-password').toString('base64')}`;
  let authenticated = false;
  const server = createServer((request, response) => {
    authenticated = request.headers.authorization === expectedAuth;
    if (authenticated) response.writeHead(404);
    else
      response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="fixture"' });
    response.end();
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  onTestFinished(
    () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      }),
  );
  const local = server.address();

  if (!local || typeof local === 'string')
    throw new Error('Fixture has no port');
  await f.runGit([
    'config',
    'credential.helper',
    '!printf "username=fixture\\npassword=dummy-password\\n"',
  ]);
  await f.runGit(['config', 'http.proxy', 'http://127.0.0.1:1']);
  await f.runGit(['config', 'remote.origin.proxy', '']);
  await f.runGit([
    'remote',
    'set-url',
    '--push',
    'origin',
    `http://127.0.0.1:${local.port}/url-secret-fixture.git?token=dummy-token`,
  ]);
  const prepared = await f.prepare();

  await expect(prepared.write(() => {})).rejects.toThrow(
    /^Could not force-push "main" to "origin\/review\/main"\.$/,
  );
  expect(authenticated).toBe(true);
});
