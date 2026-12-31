import emailLayout from "./emailLayout.cjs";

export function buildAuthEmailHtml({
  actionLink,
  otp,
}: {
  actionLink: string;
  otp: string;
}) {
  return emailLayout.renderEmail(
    `${emailLayout.emailButton("Sign in to AutoLister", actionLink)}
    <div class="email-panel" style="padding:18px 16px;background-color:#ebf3ee;border:1px solid #d3ded7;border-radius:12px;text-align:center;">
      <p style="margin:0 0 12px;color:#28543f;font-size:14px;line-height:1.5;">If the link opens in the wrong browser, enter this code in the extension.</p>
      <strong style="display:block;color:#111315;font-size:28px;line-height:36px;letter-spacing:5px;">${emailLayout.escapeEmailText(otp)}</strong>
    </div>
    <p style="margin:22px 0 0;text-align:center;font-size:14px;color:#555c56;">If you didn’t request this email, you can ignore it.</p>`,
    "Your sign-in link and code for AutoLister.",
  );
}
