// Shared by the API, Astro previews and the standalone Node reply scripts.
const name = "AutoLister";
const url = "https://autolister.app";
const ink = "#111315";
const link = "#28543f";
const logo = url + "/home-listings/arch-128.png";

function escapeEmailText(text) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function emailButton(label, href) {
  return `<div style="text-align:center;margin:24px 0;">
    <a class="email-button" href="${escapeEmailText(href)}" style="display:inline-block;background-color:${ink};color:#ffffff;text-decoration:none;padding:14px 26px;border-radius:12px;font-size:15px;line-height:20px;font-weight:600;">${escapeEmailText(label)}</a>
  </div>`;
}

function emailFooter({ unsubscribeUrl, website }) {
  if (unsubscribeUrl === undefined && !website) return "";
  const style = "color:#555c56;text-decoration:underline;";
  const content =
    unsubscribeUrl === undefined
      ? `<a href="${url}" style="${style}">autolister.app</a>`
      : `You're receiving this because you signed up for ${name}.<br />
      <a href="${escapeEmailText(unsubscribeUrl)}" style="${style}">Unsubscribe</a>
      &nbsp;·&nbsp; <a href="${url}" style="${style}">Visit Website</a>`;
  return `<tr><td class="email-footer" align="center" style="padding:18px 20px;border-top:1px solid #e7e7e1;font-size:13px;line-height:21px;color:#555c56;">${content}</td></tr>`;
}

// Body is rendered HTML. The inbox preview must always be plain text.
function renderEmail(content, preheader, options = {}) {
  return `<!doctype html>
<html>
<head>
  <meta http-equiv="Content-Type" content="text/html; charset=UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="color-scheme" content="light dark" />
  <meta name="supported-color-schemes" content="light dark" />
  <title>${name}</title>
  <style>
    body, table, td, a { -webkit-text-size-adjust:100%; -ms-text-size-adjust:100%; }
    table, td { mso-table-lspace:0pt; mso-table-rspace:0pt; }
    img { -ms-interpolation-mode:bicubic; border:0; outline:none; }
    a[x-apple-data-detectors] { color:inherit !important; text-decoration:none !important; font:inherit !important; }
    .email-body h2 { font-size:22px; line-height:1.3; color:${ink}; letter-spacing:-0.5px; }
    .email-body a { color:${link}; }
    .email-body .email-button { color:#ffffff; }
    .email-body pre { white-space:pre-wrap; word-break:break-word; }
    .email-body > :first-child { margin-top:0 !important; }
    .email-body > :last-child { margin-bottom:0 !important; }
    @media screen and (max-width:600px) {
      .email-shell { padding:12px !important; }
      .mobile-padding { padding-left:20px !important; padding-right:20px !important; }
      .email-header { padding-top:19px !important; padding-bottom:19px !important; }
      .email-body { padding-top:22px !important; padding-bottom:24px !important; }
      .fluid-img { width:100% !important; height:auto !important; }
      .mobile-stack { display:block !important; width:100% !important; }
    }
    @media (prefers-color-scheme: dark) {
      body, .email-background { background-color:#111315 !important; }
      .email-card { background-color:#1d201f !important; border-color:#383d39 !important; }
      .email-header, .email-footer, .email-body section, .email-body hr { border-color:#383d39 !important; }
      .autolister-direct-brand, .email-body h2, .email-body strong, .autolister-direct-strong { color:#fbfbf9 !important; }
      .email-body, .email-body p, .email-body ul, .autolister-direct-muted { color:#d5dad6 !important; }
      .email-footer { color:#b9c3bc !important; }
      .email-body a, .autolister-direct-link, .email-footer a { color: #a9d8bd !important; }
      .email-body .email-button { color:#111315 !important; background-color:#fbfbf9 !important; }
      .email-panel, .autolister-direct-help, .autolister-direct-billing { background-color:#23352b !important; border-color:#466252 !important; color:#d5dad6 !important; }
    }
  </style>
</head>
<body style="margin:0;padding:0;background-color:#f6f6f3;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;">
  <div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all;">${escapeEmailText(preheader)}</div>
  <table class="email-background" role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0" style="background-color:#f6f6f3;">
    <tr><td class="email-shell" align="center" style="padding:28px 16px;">
      <!--[if mso]><table role="presentation" width="600" border="0" cellpadding="0" cellspacing="0"><tr><td><![endif]-->
      <table class="email-card" role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0" style="max-width:600px;table-layout:fixed;background-color:#ffffff;border:1px solid #e1e2db;border-radius:20px;overflow:hidden;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;">
        <tr><td class="email-header mobile-padding" style="padding:24px 32px;border-bottom:1px solid #e7e7e1;">
          <table role="presentation" border="0" cellpadding="0" cellspacing="0">
            <tr>
              <td width="32" valign="middle"><img src="${logo}" width="32" height="32" alt="" style="display:block;width:32px;height:32px;border:0;" /></td>
              <td class="autolister-direct-brand" valign="middle" style="padding-left:10px;font-size:21px;line-height:26px;font-weight:700;letter-spacing:-0.7px;color:${ink};">${name}</td>
            </tr>
          </table>
        </td></tr>
        <tr><td class="email-body mobile-padding" style="padding:28px 32px 32px;color:#303632;font-size:16px;line-height:1.6;overflow-wrap:anywhere;word-break:break-word;">
          ${content}
        </td></tr>
        ${emailFooter(options)}
      </table>
      <!--[if mso]></td></tr></table><![endif]-->
    </td></tr>
  </table>
</body>
</html>`;
}

module.exports = {
  name,
  url,
  ink,
  link,
  escapeEmailText,
  emailButton,
  renderEmail,
};
