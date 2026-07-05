const nodemailer = require('nodemailer');
require('dotenv').config();

const transporter = nodemailer.createTransport({
  service: 'gmail',
  auth: {
    user: process.env.EMAIL_USER, // zshopz.nt@gmail.com
    pass: process.env.EMAIL_PASS  // oxrgxbrtxilihddw
  }
});

async function sendEmail({ to, subject, html, text }) {
  const mailOptions = {
    from: `"TOPstore" <${process.env.EMAIL_USER}>`,
    to,
    subject,
    text: text || '',
    html: html || '',
    replyTo: process.env.SUPPORT_EMAIL // TOPstore@net-shopping.com
  };

  try {
    const info = await transporter.sendMail(mailOptions);
    console.log(`Email sent successfully: ${info.messageId} to ${to}`);
    return { success: true, messageId: info.messageId };
  } catch (error) {
    console.error('Error sending email:', error);
    return { success: false, error: error.message };
  }
}

module.exports = { sendEmail, transporter };
