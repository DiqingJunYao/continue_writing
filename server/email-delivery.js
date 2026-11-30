import nodemailer from "nodemailer";

const verificationMessages = {
  signin: {
    subject: "Your Branchline sign-in link",
    heading: "Sign in to Branchline",
    intro: "Use the link below to verify your email and get back to your stories.",
    action: "Sign in",
  },
  signup: {
    subject: "Verify your email to join Branchline",
    heading: "Verify your email",
    intro: "Confirm this address to finish creating your Branchline account.",
    action: "Verify email",
  },
  reauth: {
    subject: "Confirm your Branchline account",
    heading: "Confirm your identity",
    intro: "Verify your email again to confirm that this Branchline account belongs to you.",
    action: "Confirm identity",
  },
};

const browserInstruction = "Open the link in the browser where you requested it, then select Verify email and continue.";
const expiryNotice = "This one-time link expires after 15 minutes.";
const unexpectedNotice = "If you didn’t request this email, you can safely ignore it.";
const fallbackInstruction = "If the button doesn’t open, copy and paste this link into your browser.";

function verificationHtml(message, url) {
  const link = url.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${message.subject}</title>
</head>
<body style="margin:0;padding:0;background-color:#f3f4ee;color:#17241f;font-family:Arial,Helvetica,sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#f3f4ee">
    <tr>
      <td align="center" style="padding:32px 16px;">
        <!--[if mso]><table role="presentation" width="560" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#fffefa" style="max-width:560px;border:1px solid #d8ddd4;border-radius:16px;border-collapse:separate;">
          <tr>
            <td bgcolor="#183d35" style="padding:22px 28px;border-bottom:4px solid #ed684f;border-radius:15px 15px 0 0;">
              <p style="margin:0;color:#fffefa;font-family:Georgia,serif;font-size:25px;font-weight:bold;line-height:1.2;">Branchline</p>
            </td>
          </tr>
          <tr>
            <td style="padding:30px 28px 26px;">
              <h1 style="margin:0 0 14px;color:#183d35;font-family:Georgia,serif;font-size:30px;font-weight:normal;line-height:1.2;">${message.heading}</h1>
              <p style="margin:0 0 18px;color:#17241f;font-size:16px;line-height:1.6;">${message.intro}</p>
              <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td align="center" bgcolor="#183d35" style="border-radius:8px;mso-padding-alt:13px 22px;">
                    <a href="${link}" style="display:inline-block;padding:13px 22px;color:#ffffff;font-size:16px;font-weight:bold;line-height:1.3;text-decoration:none;">${message.action}</a>
                  </td>
                </tr>
              </table>
              <p style="margin:18px 0 22px;color:#36473f;font-size:15px;line-height:1.6;">${browserInstruction}</p>
              <p style="margin:0 0 24px;padding:12px 15px;border-left:3px solid #24584d;background-color:#dceee4;color:#183d35;font-size:14px;line-height:1.5;">${expiryNotice}</p>
              <p style="margin:0 0 7px;color:#36473f;font-size:14px;line-height:1.5;">${fallbackInstruction}</p>
              <p style="margin:0;font-size:13px;line-height:1.5;overflow-wrap:anywhere;word-break:break-all;"><a href="${link}" style="color:#24584d;text-decoration:underline;">${link}</a></p>
            </td>
          </tr>
          <tr>
            <td bgcolor="#f8f9f4" style="padding:18px 28px;border-top:1px solid #d8ddd4;border-radius:0 0 15px 15px;">
              <p style="margin:0;color:#4c5d54;font-size:14px;line-height:1.5;">${unexpectedNotice}</p>
            </td>
          </tr>
        </table>
        <!--[if mso]></td></tr></table><![endif]-->
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export function configureEmailAuth(env) {
  const { SMTP_URL, EMAIL_FROM, EMAIL_LINK_SECRET } = env;
  if (!SMTP_URL || !EMAIL_FROM || !EMAIL_LINK_SECRET) return null;

  const key = Buffer.from(EMAIL_LINK_SECRET, "base64url");
  if (key.length !== 32 || key.toString("base64url") !== EMAIL_LINK_SECRET) {
    throw new Error("EMAIL_LINK_SECRET must be a base64url-encoded 32-byte key.");
  }

  let smtp;
  try {
    smtp = new URL(SMTP_URL);
  } catch {
    throw new Error("SMTP_URL must be a valid smtp:// or smtps:// URL.");
  }
  if (!["smtp:", "smtps:"].includes(smtp.protocol) || !smtp.hostname ||
      !["", "/"].includes(smtp.pathname) || smtp.search || smtp.hash) {
    throw new Error("SMTP_URL must contain an SMTP host and optional port and credentials.");
  }
  if (/[\r\n]/.test(EMAIL_FROM)) throw new Error("EMAIL_FROM must be a single sender address.");

  const host = smtp.hostname.replace(/^\[|\]$/g, "");
  const port = Number(smtp.port || (smtp.protocol === "smtps:" ? 465 : 587));
  const secure = smtp.protocol === "smtps:";
  const local = ["localhost", "127.0.0.1", "::1"].includes(host);
  let auth;
  try {
    if (smtp.username || smtp.password) {
      auth = { user: decodeURIComponent(smtp.username), pass: decodeURIComponent(smtp.password) };
    }
  } catch {
    throw new Error("Percent-encode special characters in the SMTP username and password.");
  }
  const mailer = nodemailer.createTransport({
    host, port, secure, auth,
    requireTLS: !secure && (!local || env.NODE_ENV === "production"),
    connectionTimeout: 8_000,
    greetingTimeout: 8_000,
    socketTimeout: 15_000,
  });

  return {
    key,
    async sendVerification({ email, url, mode }) {
      const message = verificationMessages[mode];
      await mailer.sendMail({
        from: EMAIL_FROM,
        to: { address: email },
        subject: message.subject,
        text: [
          message.heading,
          message.intro,
          browserInstruction,
          url,
          expiryNotice,
          unexpectedNotice,
        ].join("\n\n"),
        html: verificationHtml(message, url),
      });
    },
  };
}
