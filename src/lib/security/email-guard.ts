// Timestamp: 2026-12-01 15:25

/**
 * Pure email anti-abuse helpers (zero external imports so native node:test can import directly).
 */

const DISPOSABLE_EMAIL_DOMAINS = new Set<string>([
  "10minutemail.com",
  "10minutemail.net",
  "10minutemail.org",
  "1secmail.com",
  "1secmail.net",
  "1secmail.org",
  "20minutemail.com",
  "24mail.chacuo.net",
  "bccto.me",
  "binkmail.com",
  "bobmail.info",
  "chacuo.net",
  "chammy.info",
  "crazymailing.com",
  "devnullmail.com",
  "discard.email",
  "dispostable.com",
  "dodgit.com",
  "dropmail.me",
  "e4ward.com",
  "emailfake.com",
  "emailondeck.com",
  "fakeinbox.com",
  "filzmail.com",
  "generator.email",
  "getairmail.com",
  "getnada.com",
  "gishpuppy.com",
  "grr.la",
  "guerrillamail.biz",
  "guerrillamail.com",
  "guerrillamail.de",
  "guerrillamail.info",
  "guerrillamail.net",
  "guerrillamail.org",
  "guerrillamailblock.com",
  "harakirimail.com",
  "inboxbear.com",
  "internxt.com",
  "jetable.org",
  "kasmail.com",
  "koszmail.pl",
  "kurzepost.de",
  "linshi-email.com",
  "luxusmail.org",
  "mail.gw",
  "mail.tm",
  "maildrop.cc",
  "mailinator.com",
  "mailnesia.com",
  "mailsac.com",
  "meltmail.com",
  "mintemail.com",
  "moakt.com",
  "mohmal.com",
  "mt2015.com",
  "mytemp.email",
  "nobulk.com",
  "noclickemail.com",
  "nospamfor.us",
  "nowmymail.com",
  "owlpic.com",
  "pokemail.net",
  "proxymail.eu",
  "rcpt.at",
  "recode.me",
  "safetymail.info",
  "sandelf.de",
  "saynotospams.com",
  "selfdestructingmail.com",
  "sharklasers.com",
  "snapmail.cc",
  "sneakemail.com",
  "sogetthis.com",
  "spam4.me",
  "spambox.us",
  "spamcero.com",
  "spamex.com",
  "spamgourmet.com",
  "spamhole.com",
  "spamify.com",
  "spammotel.com",
  "spamspot.com",
  "temp-mail.io",
  "temp-mail.org",
  "tempinbox.com",
  "tempmail.com",
  "tempmail.net",
  "tempmailo.com",
  "tempomail.fr",
  "tempr.email",
  "thankyou2010.com",
  "thisisnotmyrealemail.com",
  "throwawaymail.com",
  "tmailinator.com",
  "tmpmail.net",
  "tmpmail.org",
  "tradermail.info",
  "trashmail.com",
  "trashmail.de",
  "trashmail.net",
  "uggsrock.com",
  "veryrealemail.com",
  "wegwerfmail.de",
  "willselfdestruct.com",
  "yopmail.com",
  "yopmail.fr",
  "yopmail.net",
  "yuurok.com",
  "zehnminuten.de",
  "zippymail.info",
  "zoemail.org",
]);

export function extractEmailDomain(email: string): string {
  const trimmed = email.trim().toLowerCase();
  const atIndex = trimmed.lastIndexOf("@");
  if (atIndex <= 0 || atIndex === trimmed.length - 1) return "";
  return trimmed.slice(atIndex + 1);
}

export function isDisposableEmailDomain(email: string): boolean {
  const domain = extractEmailDomain(email);
  if (!domain) return false;
  if (DISPOSABLE_EMAIL_DOMAINS.has(domain)) return true;
  // Also match subdomains of known disposable providers (e.g. a.yopmail.com).
  for (const blocked of DISPOSABLE_EMAIL_DOMAINS) {
    if (domain.endsWith(`.${blocked}`)) {
      return true;
    }
  }
  return false;
}

export function hasPlusAlias(email: string): boolean {
  const trimmed = email.trim().toLowerCase();
  const atIndex = trimmed.lastIndexOf("@");
  if (atIndex <= 0) return false;
  return trimmed.slice(0, atIndex).includes("+");
}

/**
 * Normalizes an email address to detect alias abuse:
 * - Lowercases and trims.
 * - Strips `+tag` sub-addressing on all domains.
 * - For Gmail/Googlemail, strips dots in the local part and unifies domain to `gmail.com`.
 */
export function canonicalizeEmail(email: string): string {
  const trimmed = email.trim().toLowerCase();
  const atIndex = trimmed.lastIndexOf("@");
  if (atIndex <= 0 || atIndex === trimmed.length - 1) return trimmed;

  let local = trimmed.slice(0, atIndex);
  let domain = trimmed.slice(atIndex + 1);

  const plusIndex = local.indexOf("+");
  if (plusIndex >= 0) {
    local = local.slice(0, plusIndex);
  }

  if (domain === "googlemail.com") {
    domain = "gmail.com";
  }

  if (domain === "gmail.com") {
    local = local.replace(/\./g, "");
  }

  return `${local}@${domain}`;
}
