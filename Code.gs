const CONFIG = {
  EVENT_NAME: 'Your Event Name',
  ORGANIZER_NAME: 'Event Registration Team',
  FORM_TITLE: 'Event Registration',
  RESPONSE_SHEET_NAME: 'Attendees',
  QR_FOLDER_NAME: 'Event QR Tickets',
  QR_SIZE: '320x320',
  EMAIL_BATCH_SIZE: 15,
  EMAIL_SUBJECT_PREFIX: 'Your event QR ticket'
};

const HEADERS = [
  'Ticket ID',
  'QR Token',
  'Full Name',
  'Email Address',
  'Organization',
  'Contact Number',
  'Registration Timestamp',
  'QR Image File',
  'Registration Status',
  'Check-in Timestamp',
  'Email Status',
  'Email Error'
];

const PROP = {
  SPREADSHEET_ID: 'EVENT_SPREADSHEET_ID',
  FORM_ID: 'EVENT_FORM_ID',
  QR_FOLDER_ID: 'EVENT_QR_FOLDER_ID',
  CHECKIN_PIN: 'EVENT_CHECKIN_PIN'
};

/**
 * Creates the Google Form, linked response spreadsheet, attendee table,
 * private Drive folder, and automation triggers.
 */
function setupSystem() {
  const props = PropertiesService.getScriptProperties();

  if (props.getProperty(PROP.FORM_ID)) {
    throw new Error('Setup already completed. Do not run setupSystem() again. Use showSetupLinks() to retrieve links.');
  }

  const ss = SpreadsheetApp.create(CONFIG.EVENT_NAME + ' - Registration Database');
  const form = FormApp.create(CONFIG.FORM_TITLE);
  form.setDescription('Register for ' + CONFIG.EVENT_NAME + '. A unique QR ticket will be emailed to you.');
  form.setConfirmationMessage('Your registration has been received. Your QR ticket will be sent to the email address you provided.');
  form.setCollectEmail(false);
  form.setLimitOneResponsePerUser(false);
  form.setShowLinkToRespondAgain(false);

  form.addTextItem().setTitle('Full Name').setRequired(true);
  form.addTextItem().setTitle('Email Address').setRequired(true)
      .setHelpText('Enter an email address where your QR ticket can be delivered.');
  form.addTextItem().setTitle('Organization').setRequired(true);
  form.addTextItem().setTitle('Contact Number').setRequired(true);

  form.setDestination(FormApp.DestinationType.SPREADSHEET, ss.getId());

  const attendeeSheet = ss.insertSheet(CONFIG.RESPONSE_SHEET_NAME);
  attendeeSheet.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]);
  attendeeSheet.setFrozenRows(1);
  attendeeSheet.getRange(1, 1, 1, HEADERS.length).setFontWeight('bold');
  attendeeSheet.autoResizeColumns(1, HEADERS.length);

  const qrFolder = DriveApp.createFolder(CONFIG.QR_FOLDER_NAME);
  const pin = createPin_();

  props.setProperties({
    [PROP.SPREADSHEET_ID]: ss.getId(),
    [PROP.FORM_ID]: form.getId(),
    [PROP.QR_FOLDER_ID]: qrFolder.getId(),
    [PROP.CHECKIN_PIN]: pin
  });

  // Form trigger receives FormResponse objects. A separate time trigger retries queued emails.
  ScriptApp.newTrigger('handleRegistration')
    .forForm(form)
    .onFormSubmit()
    .create();

  ScriptApp.newTrigger('processEmailQueue')
    .timeBased()
    .everyMinutes(15)
    .create();

  Logger.log('SYSTEM CREATED');
  Logger.log('Registration form: ' + form.getPublishedUrl());
  Logger.log('Edit form: ' + form.getEditUrl());
  Logger.log('Spreadsheet: ' + ss.getUrl());
  Logger.log('QR folder (keep private): ' + qrFolder.getUrl());
  Logger.log('STAFF CHECK-IN PIN: ' + pin);
  Logger.log('Next: deploy this project as a Web App and save its URL.');
}

/** Logs the form, spreadsheet and QR folder URLs after setup. */
function showSetupLinks() {
  const form = FormApp.openById(requiredProp_(PROP.FORM_ID));
  const ss = SpreadsheetApp.openById(requiredProp_(PROP.SPREADSHEET_ID));
  const folder = DriveApp.getFolderById(requiredProp_(PROP.QR_FOLDER_ID));
  Logger.log('Registration form: ' + form.getPublishedUrl());
  Logger.log('Edit form: ' + form.getEditUrl());
  Logger.log('Spreadsheet: ' + ss.getUrl());
  Logger.log('QR folder (private): ' + folder.getUrl());
  Logger.log('Staff PIN: ' + requiredProp_(PROP.CHECKIN_PIN));
}

/** Installable Google Form submit trigger. */
function handleRegistration(e) {
  if (!e || !e.response) throw new Error('This function must run from the Form submit trigger.');
  const answers = {};
  e.response.getItemResponses().forEach(function(itemResponse) {
    answers[itemResponse.getItem().getTitle().trim()] = String(itemResponse.getResponse() || '').trim();
  });

  const name = answers['Full Name'] || '';
  const email = (answers['Email Address'] || '').trim();
  const organization = answers['Organization'] || '';
  const contact = answers['Contact Number'] || '';

  if (!name || !email || !organization || !contact || !isValidEmail_(email)) {
    console.error('Submission missing required data or has invalid email. Response ID: ' + e.response.getId());
    return;
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const sheet = getAttendeeSheet_();
    const token = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
    const ticketId = makeTicketId_();
    const timestamp = e.response.getTimestamp();

    const qrBlob = fetchQrBlob_(token, ticketId);
    const folder = DriveApp.getFolderById(requiredProp_(PROP.QR_FOLDER_ID));
    const qrFile = folder.createFile(qrBlob).setName(ticketId + '-QR.png');

    sheet.appendRow([
      ticketId, token, name, email, organization, contact, timestamp,
      qrFile.getUrl(), 'Registered', '', 'QUEUED', ''
    ]);
  } finally {
    lock.releaseLock();
  }

  // Try immediately; if Gmail quota is exhausted, the 15-minute queue trigger retries later.
  processEmailQueue();
}

/** Sends queued tickets in small batches, respecting the current Gmail recipient quota. */
function processEmailQueue() {
  const sheet = getAttendeeSheet_();
  const values = sheet.getDataRange().getValues();
  if (values.length < 2) return;

  const col = headerMap_(values[0]);
  const remaining = MailApp.getRemainingDailyQuota();
  if (remaining < 1) {
    console.log('No email quota remaining. Queued messages will retry after quota reset.');
    return;
  }

  let sentThisRun = 0;
  for (let r = 1; r < values.length; r++) {
    if (sentThisRun >= CONFIG.EMAIL_BATCH_SIZE || sentThisRun >= remaining) break;
    const status = String(values[r][col['Email Status']] || '');
    if (status !== 'QUEUED' && status !== 'RETRY') continue;

    const rowNumber = r + 1;
    try {
      const token = String(values[r][col['QR Token']]);
      const ticketId = String(values[r][col['Ticket ID']]);
      const name = String(values[r][col['Full Name']]);
      const email = String(values[r][col['Email Address']]);
      const org = String(values[r][col['Organization']]);
      const qrBlob = fetchQrBlob_(token, ticketId);

      const subject = CONFIG.EMAIL_SUBJECT_PREFIX + ' - ' + CONFIG.EVENT_NAME;
      const body = [
        'Hello ' + name + ',',
        '',
        'Thank you for registering for ' + CONFIG.EVENT_NAME + '.',
        'Your unique QR ticket is attached to this email.',
        '',
        'Ticket ID: ' + ticketId,
        'Organization: ' + org,
        '',
        'Please show the attached QR code to the event staff at the entrance.',
        'This ticket can be checked in only once. Please do not share it.',
        '',
        'Regards,',
        CONFIG.ORGANIZER_NAME
      ].join('\n');

      MailApp.sendEmail({
        to: email,
        subject: subject,
        body: body,
        name: CONFIG.ORGANIZER_NAME,
        attachments: [qrBlob]
      });
      sheet.getRange(rowNumber, col['Email Status'] + 1).setValue('SENT');
      sheet.getRange(rowNumber, col['Email Error'] + 1).clearContent();
      sentThisRun++;
    } catch (err) {
      const message = String(err && err.message ? err.message : err);
      // Do not loop forever on bad addresses or persistent failures.
      sheet.getRange(rowNumber, col['Email Status'] + 1).setValue('ERROR');
      sheet.getRange(rowNumber, col['Email Error'] + 1).setValue(message.substring(0, 500));
      console.error('Email failed on row ' + rowNumber + ': ' + message);
    }
  }
}

function retryFailedEmails() {
  const sheet = getAttendeeSheet_();
  const values = sheet.getDataRange().getValues();
  if (values.length < 2) return;
  const col = headerMap_(values[0]);
  for (let r = 1; r < values.length; r++) {
    if (String(values[r][col['Email Status']]) === 'ERROR') {
      sheet.getRange(r + 1, col['Email Status'] + 1).setValue('RETRY');
    }
  }
  processEmailQueue();
}

// -------------------- Web app (API for the hosted scanner) --------------------

/** Simple status page. The scanner UI is hosted separately. */
function doGet() {
  return ContentService.createTextOutput('Check-in API is running.');
}

function doPost(e) {
  let req;
  try {
    req = JSON.parse(e.postData.contents);
  } catch (err) {
    return json_({ ok: false, message: 'Bad request.' });
  }

  // Basic brute-force protection: lock out after 10 wrong PINs for 10 minutes.
  const cache = CacheService.getScriptCache();
  const fails = Number(cache.get('pinFails') || 0);
  if (fails >= 10) {
    return json_({ ok: false, message: 'Too many wrong PIN attempts. Try again in 10 minutes.' });
  }
  if (!validPin_(req.pin)) {
    cache.put('pinFails', String(fails + 1), 600);
    return json_({ ok: false, message: 'Incorrect staff PIN.' });
  }

  switch (req.action) {
    case 'login':
      return json_({ ok: true });

    case 'stats':
      return json_(getCheckInStats(req.pin));

    case 'checkin': {
      let code = String(req.code || '').trim();
      // Manual entry: allow the readable Ticket ID (EVT-20261212-A1B2C3) as well as the QR token.
      if (/^EVT-\d{8}-[A-F0-9]{6}$/i.test(code)) {
        const token = tokenFromTicketId_(code);
        if (!token) return json_({ ok: false, message: 'Ticket ID not found.' });
        code = token;
      }
      return json_(checkInTicket(code, req.pin));
    }

    default:
      return json_({ ok: false, message: 'Unknown action.' });
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function tokenFromTicketId_(ticketId) {
  const values = getAttendeeSheet_().getDataRange().getValues();
  if (values.length < 2) return '';
  const col = headerMap_(values[0]);
  for (let r = 1; r < values.length; r++) {
    if (String(values[r][col['Ticket ID']]).toUpperCase() === ticketId.toUpperCase()) {
      return String(values[r][col['QR Token']]);
    }
  }
  return '';
}

/** Called by the API. PIN is checked on the server, not trusted from the browser. */
function checkInTicket(token, pin) {
  if (!validPin_(pin)) return { ok: false, message: 'Incorrect staff PIN.' };
  token = String(token || '').trim();
  if (!/^[a-f0-9]{64}$/i.test(token)) return { ok: false, message: 'Invalid QR ticket format.' };

  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const sheet = getAttendeeSheet_();
    const values = sheet.getDataRange().getValues();
    const col = headerMap_(values[0]);

    for (let r = 1; r < values.length; r++) {
      if (String(values[r][col['QR Token']]) !== token) continue;

      const status = String(values[r][col['Registration Status']] || '');
      const name = String(values[r][col['Full Name']] || '');
      const organization = String(values[r][col['Organization']] || '');
      const rowNumber = r + 1;

      if (status === 'Checked In') {
        return { ok: false, already: true, message: name + ' has already checked in.' };
      }
      if (status !== 'Registered') {
        return { ok: false, message: 'This ticket is not eligible for check-in. Status: ' + status };
      }

      const checkedAt = new Date();
      sheet.getRange(rowNumber, col['Registration Status'] + 1).setValue('Checked In');
      sheet.getRange(rowNumber, col['Check-in Timestamp'] + 1).setValue(checkedAt);
      return {
        ok: true,
        message: 'Check-in successful',
        name: name,
        organization: organization,
        time: Utilities.formatDate(checkedAt, Session.getScriptTimeZone(), 'MMM d, yyyy h:mm:ss a')
      };
    }
    return { ok: false, message: 'Ticket not found. Check that this QR belongs to this event.' };
  } finally {
    lock.releaseLock();
  }
}

/** Staff PIN validation. */
function validateStaffPin(pin) {
  return validPin_(pin);
}

/** Basic live counts for the scanner dashboard. */
function getCheckInStats(pin) {
  if (!validPin_(pin)) return { ok: false, message: 'Incorrect staff PIN.' };
  const values = getAttendeeSheet_().getDataRange().getValues();
  if (values.length < 2) return { ok: true, total: 0, checkedIn: 0, registered: 0 };
  const col = headerMap_(values[0]);
  let checkedIn = 0;
  for (let r = 1; r < values.length; r++) {
    if (String(values[r][col['Registration Status']]) === 'Checked In') checkedIn++;
  }
  const total = values.length - 1;
  return { ok: true, total: total, checkedIn: checkedIn, registered: total - checkedIn };
}

// -------------------- Private helpers --------------------

function getAttendeeSheet_() {
  const ss = SpreadsheetApp.openById(requiredProp_(PROP.SPREADSHEET_ID));
  const sheet = ss.getSheetByName(CONFIG.RESPONSE_SHEET_NAME);
  if (!sheet) throw new Error('Attendees sheet is missing.');
  return sheet;
}

function headerMap_(headers) {
  const map = {};
  headers.forEach(function(h, i) { map[String(h).trim()] = i; });
  HEADERS.forEach(function(h) {
    if (map[h] === undefined) throw new Error('Missing column in Attendees sheet: ' + h);
  });
  return map;
}

function fetchQrBlob_(token, ticketId) {
  const url = 'https://api.qrserver.com/v1/create-qr-code/?size=' +
    encodeURIComponent(CONFIG.QR_SIZE) + '&format=png&data=' + encodeURIComponent(token);
  const response = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
  if (response.getResponseCode() !== 200) {
    throw new Error('QR image service returned HTTP ' + response.getResponseCode());
  }
  return response.getBlob().setName(ticketId + '-QR.png');
}

function makeTicketId_() {
  const date = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyyMMdd');
  const suffix = Utilities.getUuid().replace(/-/g, '').substring(0, 6).toUpperCase();
  return 'EVT-' + date + '-' + suffix;
}

function createPin_() {
  return String(Math.floor(100000 + Math.random() * 900000));
}

function validPin_(pin) {
  const saved = PropertiesService.getScriptProperties().getProperty(PROP.CHECKIN_PIN);
  return !!saved && String(pin || '') === saved;
}

function requiredProp_(key) {
  const value = PropertiesService.getScriptProperties().getProperty(key);
  if (!value) throw new Error('Missing setup property: ' + key + '. Run setupSystem() first.');
  return value;
}

function isValidEmail_(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}
