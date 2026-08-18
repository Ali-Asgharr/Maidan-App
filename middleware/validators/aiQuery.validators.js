const { body, param } = require('express-validator');

const askQuestionValidation = [
  body('question')
    .trim()
    .notEmpty()
    .withMessage('A question is required.')
    .isLength({ max: 500 })
    .withMessage('Question must be under 500 characters.'),
  // Absent on the first turn of a new conversation, so optional rather than
  // required — but when present it has to be an id, since it goes into a
  // lookup that decides which thread gets appended to.
  body('conversationId')
    .optional({ values: 'falsy' })
    .isInt({ min: 1 })
    .withMessage('conversationId must be a positive integer.'),
  body('scope')
    .optional({ values: 'falsy' })
    .isIn(['bookings', 'expenses', 'investors'])
    .withMessage('scope must be bookings, expenses or investors.'),
];

const conversationIdValidation = [
  param('id').isInt({ min: 1 }).withMessage('Invalid conversation id.'),
];

module.exports = { askQuestionValidation, conversationIdValidation };
