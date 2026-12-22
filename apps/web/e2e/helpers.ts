import { expect } from '@playwright/test';
import type { ApiClient, Role } from '@ss/sdk';

/** See playwright.config.ts. Mailpit catches the API's SMTP mail locally. */
export const MAILPIT = 'http://localhost:8025';

interface MailpitList {
  messages: { ID: string; To: { Address: string }[] }[];
}

/** Sends an invitation and returns the path of the link in the email. */
export async function inviteAndReadLink(
  api: ApiClient,
  orgId: string,
  email: string,
  role: Role,
): Promise<string> {
  await api.orgs.invite(orgId, { email, role });
  let id: string | undefined;
  await expect
    .poll(
      async () => {
        const res = await fetch(
          `${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`,
        );
        const list = (await res.json()) as MailpitList;
        id = list.messages.find((m) => m.To.some((to) => to.Address === email))?.ID;
        return id;
      },
      { timeout: 10_000 },
    )
    .toBeTruthy();
  const message = (await (await fetch(`${MAILPIT}/api/v1/message/${id}`)).json()) as {
    Text: string;
  };
  const link = /https?:\/\/\S+\/invite\/[A-Za-z0-9_-]{43}/.exec(message.Text)?.[0];
  expect(link, 'invitation link in the email').toBeTruthy();
  // The email links to /invite/<token> on WEB_ORIGIN; the middleware adds the locale.
  const path = new URL(link!).pathname;
  expect(path).toMatch(/^\/invite\/[A-Za-z0-9_-]{43}$/);
  return path;
}
