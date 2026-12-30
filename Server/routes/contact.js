// Contact-page enquiries: emailed to the shop, with the customer's address as reply-to.
// Nothing is stored; if the email can't be sent the customer is told, so no enquiry is
// silently lost.
const express = require('express');
const { createRateLimit } = require('../middleware/security');
const { sendContactEnquiryEmail, sendAppointmentAckEmail } = require('../services/emailService');
const { logger } = require('../config/database');

const router = express.Router();
const limit = createRateLimit({ windowMs: 15 * 60 * 1000, max: 10 });

const SUBJECTS = { bespoke: 'Bespoke', order: 'An order', repairs: 'Repairs', valuations: 'Valuations', watches: 'Watches', other: 'Something else', appointment: 'Appointment request' };

// Appointment requests (the Book an appointment page). The shop opens Monday to Saturday,
// 9:30 am to 5:00 pm, so a request is for a future day that is not a Sunday, at a half-hour slot.
const SERVICES = {
  bespoke: 'Bespoke consultation', rings: 'Engagement or wedding rings', repairs: 'Jewellery repair',
  valuations: 'Valuation', watches: 'Watch repair', other: 'Something else',
};
const SLOTS = ['09:30', '10:00', '10:30', '11:00', '11:30', '12:00', '12:30', '13:00', '13:30', '14:00', '14:30', '15:00', '15:30', '16:00', '16:30'];
const londonToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' }); // YYYY-MM-DD
function appointmentErrors(date, time) {
  const errors = [];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T12:00:00Z`))) errors.push('Please choose a date.');
  else if (date <= londonToday()) errors.push('Please choose a date from tomorrow onwards.');
  else if (new Date(`${date}T12:00:00Z`).getUTCDay() === 0) errors.push('We are closed on Sundays. Please choose another day.');
  if (!SLOTS.includes(time)) errors.push('Please choose a time.');
  return errors;
}
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

router.post('/', limit, async (req, res) => {
  const b = req.body || {};
  // Hidden field real visitors never fill in; bots usually do. Pretend it worked.
  if (str(b.website, 200)) return res.json({ success: true });

  const enquiry = {
    name: str(b.name, 120),
    email: str(b.email, 200),
    phone: str(b.phone, 40),
    subject: SUBJECTS[b.subject] || SUBJECTS.other,
    message: str(b.message, 5000),
    newsletter: b.newsletter === true,
  };
  const isAppointment = b.subject === 'appointment';
  if (isAppointment) {
    enquiry.appointment = { service: SERVICES[b.service] || SERVICES.other, date: str(b.date, 10), time: str(b.time, 5) };
  }
  const errors = [];
  if (!enquiry.name) errors.push('Please enter your name.');
  if (!EMAIL_RE.test(enquiry.email)) errors.push('Please enter a valid email address.');
  if (isAppointment) {
    if (!enquiry.phone) errors.push('Please enter a telephone number so we can confirm your appointment.');
    errors.push(...appointmentErrors(enquiry.appointment.date, enquiry.appointment.time));
  } else if (!enquiry.message) errors.push('Please enter a message.');
  if (errors.length) return res.status(400).json({ success: false, message: errors.join(' ') });

  try {
    await sendContactEnquiryEmail(enquiry);
    // The customer's copy is a courtesy: if it fails, the shop still has the request.
    if (isAppointment) {
      sendAppointmentAckEmail(enquiry).catch((err) => logger.error(`Appointment acknowledgement failed: ${err.message}`));
    }
    return res.json({ success: true });
  } catch (err) {
    logger.error(`Contact enquiry email failed: ${err.message}`);
    return res.status(502).json({ success: false, message: 'We could not send your enquiry just now.' });
  }
});

module.exports = router;
