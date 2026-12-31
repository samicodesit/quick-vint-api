export const name: string;
export const url: string;
export const ink: string;
export const link: string;
export function escapeEmailText(value: string): string;
export function emailButton(label: string, href: string): string;
export function renderEmail(
  content: string,
  preheader: string,
  options?: { unsubscribeUrl?: string; website?: boolean },
): string;
