// backend/routes/studentProfile.js
// The signed-in student's own profile, mounted at /api/student/profile.

const express = require('express');
const { body } = require('express-validator');

const profileController = require('../controllers/profileController');
const { requireAuth, requireRole } = require('../middleware/auth');
const { validate } = require('../middleware/validate');

const router = express.Router();
router.use(requireAuth, requireRole('student'));

const PHONE = /^[+0-9][0-9 ()-]{6,19}$/; // e.g. +63 917 555 0142 or 0917-555-0142

router.get('/', profileController.show);

// Contact details only: names, birth date and academic details are
// changed by the registrar.
router.patch(
  '/',
  validate([
    body('contactNumber').isString().trim().matches(PHONE).withMessage('Enter a valid contact number, e.g. +63 917 555 0142.'),
    body('homeAddress').isString().trim().isLength({ min: 5, max: 255 }).withMessage('Enter your home address.'),
    body('emergencyName').isString().trim().isLength({ min: 2, max: 150 }).withMessage('Enter an emergency contact name.'),
    body('emergencyRelationship').isString().trim().isLength({ min: 2, max: 50 }).withMessage('Enter the relationship, e.g. Mother.'),
    body('emergencyNumber').isString().trim().matches(PHONE).withMessage('Enter a valid contact number.'),
  ]),
  profileController.updateContact
);

router.get('/photo', profileController.photo);
// The body is the raw image; the size limit in Settings is checked by the service.
router.post('/photo', express.raw({ type: () => true, limit: '10mb' }), profileController.uploadPhoto);
router.delete('/photo', profileController.removePhoto);

module.exports = router;