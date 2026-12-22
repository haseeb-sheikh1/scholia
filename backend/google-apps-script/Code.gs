/**
 * ============================================================================
 * Scholia — Free Email Reminder & Subscription Backend
 * Platform: Google Apps Script + Google Sheets + Gmail (MailApp)
 * Cost: $0 · Zero credit card · No custom domain required
 * ============================================================================
 *
 * SETUP:
 * 1. Create a Google Sheet and open Extensions -> Apps Script.
 * 2. Paste this entire file into Code.gs and save.
 * 3. Run `setupSheets()` once from the editor to create the `Reminders`
 *    and `Subscribers` tabs with header rows.
 * 4. Click Deploy -> New deployment -> Web app:
 *      - Execute as: Me
 *      - Who has access: Anyone
 * 5. Copy the `/exec` URL and set it as `PUBLIC_REMINDER_ENDPOINT` in your
 *    Cloudflare Pages environment variables (and `.env` locally).
 * 6. In Apps Script Triggers (clock icon), add a Time-driven Hourly trigger
 *    for `processDueReminders`.
 *
 * IMPORTANT: Whenever you edit Code.gs, choose Deploy -> Manage deployments
 * -> Edit (pencil) -> Version: "New version" -> Deploy.
 */

var REMINDERS_SHEET = 'Reminders';
var SUBSCRIBERS_SHEET = 'Subscribers';
var PUBLICATION_NAME = 'Scholia';
var MAX_ACTIVE_REMINDERS_PER_EMAIL = 5;
var MIN_QUOTA_RESERVE = 5;

var REMINDER_HEADERS = [
  'token',
  'email',
  'essay_title',
  'essay_url',
  'note',
  'remind_at',
  'status',
  'created_at',
  'verified_at',
  'sent_at',
];

var SUBSCRIBER_HEADERS = [
  'token',
  'email',
  'status',
  'created_at',
  'verified_at',
  'unsubscribed_at',
];

/**
 * Run this once manually inside the Apps Script editor to initialize
 * the `Reminders` and `Subscribers` sheet tabs and header rows.
 */
function setupSheets() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  ensureSheetWithHeaders_(ss, REMINDERS_SHEET, REMINDER_HEADERS);
  ensureSheetWithHeaders_(ss, SUBSCRIBERS_SHEET, SUBSCRIBER_HEADERS);
}

function ensureSheetWithHeaders_(ss, name, headers) {
  var sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
  }
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(headers);
    sheet.getRange(1, 1, 1, headers.length).setFontWeight('bold');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

/**
 * Handles POST requests from the Astro site's ReminderWidget.
 * Uses text/plain;charset=utf-8 from the browser to avoid CORS OPTIONS preflight.
 */
function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonResponse_({ ok: false, error: 'Empty request body.' });
    }

    var payload = JSON.parse(e.postData.contents);

    // Honeypot check: silently pretend success to deter dumb bots
    if (payload.website_url && String(payload.website_url).trim() !== '') {
      return jsonResponse_({ ok: true, message: 'Request received.' });
    }

    var email = normalizeEmail_(payload.email);
    if (!isValidEmail_(email)) {
      return jsonResponse_({ ok: false, error: 'Please provide a valid email address.' });
    }

    if (MailApp.getRemainingDailyQuota() < 2) {
      return jsonResponse_({
        ok: false,
        error: 'Daily email quota reached. Please try again tomorrow.',
      });
    }

    var action = String(payload.action || 'remind').toLowerCase();
    if (action === 'subscribe') {
      return handleSubscribePost_(email);
    }

    return handleReminderPost_(email, payload);
  } catch (err) {
    return jsonResponse_({
      ok: false,
      error: 'Unable to process request: ' + (err && err.message ? err.message : String(err)),
    });
  }
}

function handleReminderPost_(email, payload) {
  var remindAtStr = String(payload.remindAt || '').trim();
  var remindDate = parseDateOnly_(remindAtStr);
  if (!remindDate) {
    return jsonResponse_({ ok: false, error: 'Invalid reminder date format (expected YYYY-MM-DD).' });
  }

  var todayStart = startOfToday_();
  if (remindDate.getTime() < todayStart.getTime()) {
    return jsonResponse_({ ok: false, error: 'Reminder date must be today or in the future.' });
  }

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ensureSheetWithHeaders_(ss, REMINDERS_SHEET, REMINDER_HEADERS);
  var rows = sheet.getDataRange().getValues();

  // Enforce per-email active reminder limit (PENDING_VERIFY or SCHEDULED)
  var activeCount = 0;
  for (var i = 1; i < rows.length; i++) {
    var rowEmail = normalizeEmail_(rows[i][1]);
    var rowStatus = String(rows[i][6] || '');
    if (
      rowEmail === email &&
      (rowStatus === 'PENDING_VERIFY' || rowStatus === 'SCHEDULED')
    ) {
      activeCount++;
    }
  }

  if (activeCount >= MAX_ACTIVE_REMINDERS_PER_EMAIL) {
    return jsonResponse_({
      ok: false,
      error:
        'You already have ' +
        MAX_ACTIVE_REMINDERS_PER_EMAIL +
        ' active reminders. Please verify or cancel an existing reminder first.',
    });
  }

  var token = Utilities.getUuid();
  var essayTitle = String(payload.essayTitle || 'Selected Essay').trim().slice(0, 180);
  var essayUrl = sanitizeHttpUrl_(String(payload.essayUrl || '').trim());
  var note = String(payload.note || '').trim().slice(0, 280);
  var nowIso = new Date().toISOString();

  sheet.appendRow([
    token,
    email,
    essayTitle,
    essayUrl,
    note,
    formatDateOnly_(remindDate),
    'PENDING_VERIFY',
    nowIso,
    '',
    '',
  ]);

  var webAppUrl = ScriptApp.getService().getUrl();
  var verifyUrl = webAppUrl + '?action=verify&token=' + encodeURIComponent(token);
  var cancelUrl = webAppUrl + '?action=cancel&token=' + encodeURIComponent(token);

  var subject = '[' + PUBLICATION_NAME + '] Confirm your reading reminder: ' + essayTitle;
  var plainBody =
    'You requested a reading reminder for "' +
    essayTitle +
    '" on ' +
    formatDateOnly_(remindDate) +
    '.\n\n' +
    (note ? 'Your note: ' + note + '\n\n' : '') +
    'Confirm & Schedule Reminder:\n' +
    verifyUrl +
    '\n\n' +
    'Cancel / Ignore:\n' +
    cancelUrl +
    '\n\nIf you did not request this, you can safely ignore this message.';

  var htmlBody =
    '<div style="font-family: Georgia, serif; max-width: 580px; margin: 0 auto; color: #1f1f1f; line-height: 1.6;">' +
    '<p style="font-family: sans-serif; font-size: 12px; letter-spacing: 0.1em; text-transform: uppercase; color: #b8860b;">' +
    escapeHtml_(PUBLICATION_NAME) +
    '</p>' +
    '<h2 style="margin: 8px 0 12px;">Confirm Your Reading Reminder</h2>' +
    '<p>You asked to be reminded on <strong>' +
    escapeHtml_(formatDateOnly_(remindDate)) +
    '</strong> to revisit:</p>' +
    '<p style="font-size: 18px; margin: 12px 0;"><strong>' +
    escapeHtml_(essayTitle) +
    '</strong></p>' +
    (note
      ? '<blockquote style="border-left: 2px dotted #b8860b; padding-left: 12px; color: #555; font-style: italic;">' +
        escapeHtml_(note) +
        '</blockquote>'
      : '') +
    '<p style="margin: 24px 0;">' +
    '<a href="' +
    escapeHtml_(verifyUrl) +
    '" style="background: #1a2b49; color: #ffffff; padding: 10px 20px; border-radius: 999px; text-decoration: none; font-family: sans-serif; font-size: 13px; font-weight: bold;">Verify &amp; Schedule Reminder</a>' +
    '</p>' +
    '<p style="font-family: sans-serif; font-size: 12px; color: #737373;">' +
    'Didn\'t request this? <a href="' +
    escapeHtml_(cancelUrl) +
    '">Cancel this reminder</a> or ignore this email.' +
    '</p></div>';

  MailApp.sendEmail({
    to: email,
    subject: subject,
    body: plainBody,
    htmlBody: htmlBody,
  });

  return jsonResponse_({
    ok: true,
    message:
      'Verification email sent to ' +
      email +
      '. Click the link in your inbox to schedule your reminder.',
  });
}

function handleSubscribePost_(email) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ensureSheetWithHeaders_(ss, SUBSCRIBERS_SHEET, SUBSCRIBER_HEADERS);
  var rows = sheet.getDataRange().getValues();

  for (var i = 1; i < rows.length; i++) {
    if (normalizeEmail_(rows[i][1]) === email && rows[i][2] === 'VERIFIED') {
      return jsonResponse_({
        ok: true,
        message: 'This email address is already subscribed to new essay alerts.',
      });
    }
  }

  var token = Utilities.getUuid();
  var nowIso = new Date().toISOString();
  sheet.appendRow([token, email, 'PENDING_VERIFY', nowIso, '', '']);

  var webAppUrl = ScriptApp.getService().getUrl();
  var verifyUrl = webAppUrl + '?action=verify_sub&token=' + encodeURIComponent(token);
  var unsubUrl = webAppUrl + '?action=unsubscribe&token=' + encodeURIComponent(token);

  var subject = '[' + PUBLICATION_NAME + '] Confirm your subscription to new essays';
  var plainBody =
    'Please confirm you would like to receive alerts when new essays are published at ' +
    PUBLICATION_NAME +
    '.\n\nConfirm subscription:\n' +
    verifyUrl +
    '\n\nIgnore / Unsubscribe:\n' +
    unsubUrl;

  var htmlBody =
    '<div style="font-family: Georgia, serif; max-width: 580px; margin: 0 auto; color: #1f1f1f; line-height: 1.6;">' +
    '<p style="font-family: sans-serif; font-size: 12px; letter-spacing: 0.1em; text-transform: uppercase; color: #b8860b;">' +
    escapeHtml_(PUBLICATION_NAME) +
    '</p>' +
    '<h2>Confirm Your Essay Alert Subscription</h2>' +
    '<p>Click below to verify your email address for occasional notifications when new essays and study notes appear.</p>' +
    '<p style="margin: 24px 0;">' +
    '<a href="' +
    escapeHtml_(verifyUrl) +
    '" style="background: #1a2b49; color: #ffffff; padding: 10px 20px; border-radius: 999px; text-decoration: none; font-family: sans-serif; font-size: 13px; font-weight: bold;">Confirm Subscription</a>' +
    '</p>' +
    '<p style="font-family: sans-serif; font-size: 12px; color: #737373;">' +
    'Didn\'t sign up? <a href="' +
    escapeHtml_(unsubUrl) +
    '">Cancel</a> or ignore this email.' +
    '</p></div>';

  MailApp.sendEmail({
    to: email,
    subject: subject,
    body: plainBody,
    htmlBody: htmlBody,
  });

  return jsonResponse_({
    ok: true,
    message:
      'Confirmation email sent to ' +
      email +
      '. Please click the link inside to complete your subscription.',
  });
}

/**
 * Handles GET clicks from verification, cancel, snooze, and unsubscribe links.
 */
function doGet(e) {
  var params = (e && e.parameter) || {};
  var action = String(params.action || '').toLowerCase();
  var token = String(params.token || '').trim();

  if (!action || !token) {
    return htmlStatusPage_(
      'Reminder Service Active',
      'This endpoint powers double-opt-in reading reminders and essay alerts for ' +
        PUBLICATION_NAME +
        '.',
    );
  }

  var ss = SpreadsheetApp.getActiveSpreadsheet();

  if (action === 'verify' || action === 'cancel' || action === 'snooze') {
    var remSheet = ensureSheetWithHeaders_(ss, REMINDERS_SHEET, REMINDER_HEADERS);
    var remRows = remSheet.getDataRange().getValues();
    for (var i = 1; i < remRows.length; i++) {
      if (String(remRows[i][0]) === token) {
        var rowIndex = i + 1;
        var title = String(remRows[i][2] || 'your essay');
        if (action === 'verify') {
          remSheet.getRange(rowIndex, 7).setValue('SCHEDULED');
          remSheet.getRange(rowIndex, 9).setValue(new Date().toISOString());
          return htmlStatusPage_(
            'Reminder Scheduled',
            'Your reminder for "' +
              title +
              '" is confirmed for ' +
              String(remRows[i][5]) +
              '.',
          );
        }
        if (action === 'cancel') {
          remSheet.getRange(rowIndex, 7).setValue('CANCELLED');
          return htmlStatusPage_(
            'Reminder Cancelled',
            'Your reminder for "' + title + '" has been cancelled.',
          );
        }
        if (action === 'snooze') {
          var snoozeDate = new Date();
          snoozeDate.setDate(snoozeDate.getDate() + 7);
          var snoozeStr = formatDateOnly_(snoozeDate);
          remSheet.getRange(rowIndex, 6).setValue(snoozeStr);
          remSheet.getRange(rowIndex, 7).setValue('SCHEDULED');
          return htmlStatusPage_(
            'Reminder Snoozed 7 Days',
            'We will remind you about "' + title + '" on ' + snoozeStr + '.',
          );
        }
      }
    }
    return htmlStatusPage_('Link Not Found', 'This reminder token could not be found or has expired.');
  }

  if (action === 'verify_sub' || action === 'unsubscribe') {
    var subSheet = ensureSheetWithHeaders_(ss, SUBSCRIBERS_SHEET, SUBSCRIBER_HEADERS);
    var subRows = subSheet.getDataRange().getValues();
    for (var j = 1; j < subRows.length; j++) {
      if (String(subRows[j][0]) === token) {
        var subRowIndex = j + 1;
        if (action === 'verify_sub') {
          subSheet.getRange(subRowIndex, 3).setValue('VERIFIED');
          subSheet.getRange(subRowIndex, 5).setValue(new Date().toISOString());
          return htmlStatusPage_(
            'Subscription Confirmed',
            'Thank you! You are now subscribed to new essay alerts from ' +
              PUBLICATION_NAME +
              '.',
          );
        }
        if (action === 'unsubscribe') {
          subSheet.getRange(subRowIndex, 3).setValue('UNSUBSCRIBED');
          subSheet.getRange(subRowIndex, 6).setValue(new Date().toISOString());
          return htmlStatusPage_(
            'Unsubscribed',
            'You have been removed from ' + PUBLICATION_NAME + ' essay alerts.',
          );
        }
      }
    }
    return htmlStatusPage_('Link Not Found', 'This subscription token could not be found.');
  }

  return htmlStatusPage_('Unknown Action', 'Unsupported request action.');
}

/**
 * Time-driven trigger (run hourly): scans SCHEDULED reminders due today or earlier
 * and sends reminder emails with Snooze 7 Days and Cancel links.
 */
function processDueReminders() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ensureSheetWithHeaders_(ss, REMINDERS_SHEET, REMINDER_HEADERS);
  var rows = sheet.getDataRange().getValues();
  var todayStr = formatDateOnly_(new Date());
  var webAppUrl = ScriptApp.getService().getUrl();

  for (var i = 1; i < rows.length; i++) {
    if (MailApp.getRemainingDailyQuota() <= MIN_QUOTA_RESERVE) {
      Logger.log('Stopping reminder batch early to preserve daily Gmail quota.');
      break;
    }

    var status = String(rows[i][6] || '');
    if (status !== 'SCHEDULED') continue;

    var remindAtRaw = rows[i][5];
    var remindDateStr =
      remindAtRaw instanceof Date
        ? formatDateOnly_(remindAtRaw)
        : String(remindAtRaw || '').trim();

    if (!remindDateStr || remindDateStr > todayStr) continue;

    var token = String(rows[i][0]);
    var email = normalizeEmail_(rows[i][1]);
    var essayTitle = String(rows[i][2] || 'Reading Reminder');
    var essayUrl = sanitizeHttpUrl_(String(rows[i][3] || ''));
    var note = String(rows[i][4] || '');

    var snoozeUrl = webAppUrl + '?action=snooze&token=' + encodeURIComponent(token);
    var cancelUrl = webAppUrl + '?action=cancel&token=' + encodeURIComponent(token);

    var subject = '[' + PUBLICATION_NAME + '] Reading Reminder: ' + essayTitle;
    var plainBody =
      'Here is your scheduled reading reminder from ' +
      PUBLICATION_NAME +
      ':\n\n' +
      essayTitle +
      (essayUrl ? '\nRead online: ' + essayUrl : '') +
      (note ? '\n\nYour reading note:\n"' + note + '"' : '') +
      '\n\nSnooze 7 days: ' +
      snoozeUrl +
      '\nCancel future reminders for this item: ' +
      cancelUrl;

    var htmlBody =
      '<div style="font-family: Georgia, serif; max-width: 580px; margin: 0 auto; color: #1f1f1f; line-height: 1.65;">' +
      '<p style="font-family: sans-serif; font-size: 12px; letter-spacing: 0.1em; text-transform: uppercase; color: #b8860b;">' +
      escapeHtml_(PUBLICATION_NAME) +
      ' — Reading Reminder</p>' +
      '<h2 style="margin: 8px 0 12px;">' +
      escapeHtml_(essayTitle) +
      '</h2>' +
      (note
        ? '<p style="font-family: sans-serif; font-size: 12px; text-transform: uppercase; letter-spacing: 0.08em; color: #737373; margin-bottom: 4px;">Your Personal Note</p>' +
          '<blockquote style="border-left: 2px dotted #b8860b; padding-left: 12px; color: #333; font-style: italic; margin: 0 0 18px;">' +
          escapeHtml_(note) +
          '</blockquote>'
        : '') +
      (essayUrl
        ? '<p style="margin: 22px 0;"><a href="' +
          escapeHtml_(essayUrl) +
          '" style="background: #1a2b49; color: #ffffff; padding: 10px 20px; border-radius: 999px; text-decoration: none; font-family: sans-serif; font-size: 13px; font-weight: bold;">Open Essay</a></p>'
        : '') +
      '<hr style="border: 0; border-top: 1px dotted #b8860b; margin: 22px 0;" />' +
      '<p style="font-family: sans-serif; font-size: 12px; color: #737373;">' +
      '<a href="' +
      escapeHtml_(snoozeUrl) +
      '">Snooze 7 days</a> · <a href="' +
      escapeHtml_(cancelUrl) +
      '">Cancel</a>' +
      '</p></div>';

    MailApp.sendEmail({
      to: email,
      subject: subject,
      body: plainBody,
      htmlBody: htmlBody,
    });

    var rowIndex = i + 1;
    sheet.getRange(rowIndex, 7).setValue('SENT');
    sheet.getRange(rowIndex, 10).setValue(new Date().toISOString());
  }
}

/**
 * Optional manual broadcast helper: run from the Apps Script editor (or a small wrapper)
 * to notify all VERIFIED subscribers when a new essay is published.
 * Respects Gmail's 100 recipients/day free limit.
 */
function sendNewEssayBroadcast(title, url, summary) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ensureSheetWithHeaders_(ss, SUBSCRIBERS_SHEET, SUBSCRIBER_HEADERS);
  var rows = sheet.getDataRange().getValues();
  var webAppUrl = ScriptApp.getService().getUrl();
  var safeUrl = sanitizeHttpUrl_(url || '');
  var sent = 0;

  for (var i = 1; i < rows.length; i++) {
    if (MailApp.getRemainingDailyQuota() <= MIN_QUOTA_RESERVE) {
      Logger.log('Broadcast paused to preserve daily quota. Sent: ' + sent);
      break;
    }

    if (String(rows[i][2]) !== 'VERIFIED') continue;

    var token = String(rows[i][0]);
    var email = normalizeEmail_(rows[i][1]);
    var unsubUrl = webAppUrl + '?action=unsubscribe&token=' + encodeURIComponent(token);

    var subject = '[' + PUBLICATION_NAME + '] New Essay: ' + title;
    var plainBody =
      'A new piece has been published at ' +
      PUBLICATION_NAME +
      ':\n\n' +
      title +
      '\n' +
      (summary ? summary + '\n\n' : '\n') +
      'Read online: ' +
      safeUrl +
      '\n\nUnsubscribe: ' +
      unsubUrl;

    var htmlBody =
      '<div style="font-family: Georgia, serif; max-width: 580px; margin: 0 auto; color: #1f1f1f; line-height: 1.65;">' +
      '<p style="font-family: sans-serif; font-size: 12px; letter-spacing: 0.1em; text-transform: uppercase; color: #b8860b;">' +
      escapeHtml_(PUBLICATION_NAME) +
      ' — New Publication</p>' +
      '<h2 style="margin: 8px 0 12px;">' +
      escapeHtml_(title) +
      '</h2>' +
      (summary ? '<p style="color: #444;">' + escapeHtml_(summary) + '</p>' : '') +
      '<p style="margin: 22px 0;"><a href="' +
      escapeHtml_(safeUrl) +
      '" style="background: #1a2b49; color: #ffffff; padding: 10px 20px; border-radius: 999px; text-decoration: none; font-family: sans-serif; font-size: 13px; font-weight: bold;">Read Essay</a></p>' +
      '<hr style="border: 0; border-top: 1px dotted #b8860b; margin: 22px 0;" />' +
      '<p style="font-family: sans-serif; font-size: 12px; color: #737373;"><a href="' +
      escapeHtml_(unsubUrl) +
      '">Unsubscribe</a></p></div>';

    MailApp.sendEmail({
      to: email,
      subject: subject,
      body: plainBody,
      htmlBody: htmlBody,
    });
    sent++;
  }

  Logger.log('Broadcast complete. Emails sent: ' + sent);
}

/* ============================================================================
 * Utilities
 * ============================================================================ */

function jsonResponse_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON,
  );
}

function htmlStatusPage_(heading, message) {
  var html =
    '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<title>' +
    escapeHtml_(heading) +
    ' — ' +
    escapeHtml_(PUBLICATION_NAME) +
    '</title></head>' +
    '<body style="font-family: Georgia, serif; background: #ffffff; color: #1f1f1f; max-width: 600px; margin: 64px auto; padding: 24px; line-height: 1.65;">' +
    '<p style="font-family: sans-serif; font-size: 11px; letter-spacing: 0.14em; text-transform: uppercase; color: #b8860b;">' +
    escapeHtml_(PUBLICATION_NAME) +
    '</p>' +
    '<h1 style="margin: 8px 0 14px; font-size: 28px;">' +
    escapeHtml_(heading) +
    '</h1>' +
    '<p style="font-size: 18px; color: #444;">' +
    escapeHtml_(message) +
    '</p>' +
    '<hr style="border: 0; border-top: 1px dotted #b8860b; margin: 28px 0;" />' +
    '<p style="font-family: sans-serif; font-size: 13px; color: #737373;">You may close this tab now.</p>' +
    '</body></html>';

  return HtmlService.createHtmlOutput(html)
    .setTitle(heading)
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

function normalizeEmail_(val) {
  return String(val || '').trim().toLowerCase();
}

function isValidEmail_(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function sanitizeHttpUrl_(url) {
  if (!url) return '';
  if (/^https?:\/\//i.test(url)) return url;
  return '';
}

function parseDateOnly_(str) {
  var match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str);
  if (!match) return null;
  var year = Number(match[1]);
  var month = Number(match[2]) - 1;
  var day = Number(match[3]);
  var d = new Date(year, month, day);
  if (
    d.getFullYear() !== year ||
    d.getMonth() !== month ||
    d.getDate() !== day
  ) {
    return null;
  }
  return d;
}

function startOfToday_() {
  var now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

function formatDateOnly_(date) {
  var y = date.getFullYear();
  var m = String(date.getMonth() + 1).padStart(2, '0');
  var d = String(date.getDate()).padStart(2, '0');
  return y + '-' + m + '-' + d;
}

function escapeHtml_(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
