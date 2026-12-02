import { expect, type Page, test } from '../fixtures/browser';

async function deliverLogs(page: Page, count: number, scrollTop?: number) {
  await page.evaluate(
    ({ count, scrollTop }) => {
      const entries = document.querySelector('#debug-panel pre');

      if (entries && scrollTop !== undefined) entries.scrollTop = scrollTop;
      window.__deliver({
        requestId: 'diagnostics',
        repositoryId: '',
        generation: 0,
        body: {
          kind: 'diagnostics',
          count,
          hasErrorDetails: false,
          text: Array.from(
            { length: count },
            (_, index) => `Entry ${index + 1}`,
          ).join('\n'),
        },
      });
    },
    { count, scrollTop },
  );
}

test('a workspace without a repository shows just the three tabs in the header', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByRole('tab', { name: 'Log', exact: true })).toHaveText(
    'Log: main',
  );

  await page.evaluate(() => {
    window.__deliver({
      requestId: 'setup',
      repositoryId: '',
      generation: 2,
      body: {
        kind: 'setup',
        state: 'no-repository',
        repositories: [],
        message: 'Open a folder containing a Git repository.',
      },
    });
  });

  for (const tab of ['Log', 'Worktrees', 'Debug']) {
    await page.getByRole('tab', { name: tab, exact: true }).click();
    await expect(
      page
        .locator('header')
        .filter({ has: page.getByRole('tablist', { name: 'Git views' }) }),
    ).toHaveText('LogWorktreesDebug');
  }
});

test('Debug lands on the newest entry on first reveal and lets the user read older entries', async ({
  page,
}) => {
  await page.setViewportSize({ width: 860, height: 220 });
  await page.goto('/');
  await page.getByRole('tab', { name: 'Debug', exact: true }).click();
  const hidden = await page.addStyleTag({
    content: '#debug-panel { display: none }',
  });
  const entries = page.getByLabel('Recent diagnostics');
  const distanceFromEnd = () =>
    entries.evaluate(
      (element) =>
        element.scrollHeight - element.scrollTop - element.clientHeight,
    );

  await deliverLogs(page, 500);
  await expect(entries).toContainText('Entry 500');
  await hidden.evaluate((element) => element.parentNode?.removeChild(element));
  await expect.poll(distanceFromEnd).toBeLessThanOrEqual(2);

  await deliverLogs(page, 550);
  await expect(entries).toContainText('Entry 550');
  await expect.poll(distanceFromEnd).toBeLessThanOrEqual(2);

  await deliverLogs(page, 600, 200);
  await expect(entries).toContainText('Entry 600');
  await expect
    .poll(() => entries.evaluate((element) => element.scrollTop))
    .toBe(200);

  await page.getByRole('tab', { name: 'Worktrees' }).click();
  await page.getByRole('tab', { name: 'Debug', exact: true }).click();
  await deliverLogs(page, 600);
  await expect.poll(distanceFromEnd).toBeLessThanOrEqual(2);
});
