'use strict';

const { createRouter } = require('../../http/router');
const ctrl = require('./properties.controller');
const { requireAuth } = require('../../middleware/requireAuth');
const { requireRole } = require('../../middleware/requireRole');

const rate = require('../ratecard/ratecard.controller');

const router = createRouter();

router.use(requireAuth, requireRole('owner', 'staff'));

// Adding a property is an owner action (staff can read and edit units, not create properties).
router.post('/properties',                              requireRole('owner'), ctrl.createProperty);
router.get('/properties',                               ctrl.listProperties);
router.get('/properties/:propertyId/structure',         ctrl.getPropertyStructure);
router.get('/properties/:propertyId/config',            ctrl.getConfig);
// Changing a UPI VPA redirects rent money, so only the owner may change the config.
router.patch('/properties/:propertyId/config',          requireRole('owner'), ctrl.updateConfig);
// The rate card (Brick D1). Staff can read it (it explains what fills a new room or tenant), only the owner changes it.
router.get('/properties/:propertyId/sharing-rents',                       rate.getSharingRents);
router.put('/properties/:propertyId/sharing-rents',                       requireRole('owner'), rate.putSharingRents);
router.get('/properties/:propertyId/recurring-charges',                   rate.listRecurring);
router.post('/properties/:propertyId/recurring-charges',                  requireRole('owner'), rate.createRecurring);
router.patch('/properties/:propertyId/recurring-charges/:recurringChargeId', requireRole('owner'), rate.updateRecurring);
router.delete('/properties/:propertyId/recurring-charges/:recurringChargeId', requireRole('owner'), rate.deleteRecurring);
router.get('/dashboard',                                ctrl.getDashboard);
router.get('/properties/:propertyId',                   ctrl.getProperty);
// Renaming a property and editing its address is for staff too. Hiding it (status inactive or active) and deleting it are owner only.
function ownerForStatus(req, res, next) {
  const touchesStatus = req.body && typeof req.body === 'object' && !Array.isArray(req.body) && Object.prototype.hasOwnProperty.call(req.body, 'status');
  if (touchesStatus && req.context.role !== 'owner') return res.status(403).json({ error: 'forbidden' });
  return next();
}
router.patch('/properties/:propertyId',                 ownerForStatus, ctrl.updateProperty);
router.delete('/properties/:propertyId',                requireRole('owner'), ctrl.deleteProperty);
router.post('/properties/:propertyId/buildings',        ctrl.createBuilding);
router.get('/properties/:propertyId/buildings',         ctrl.listBuildings);
router.post('/properties/:propertyId/meter-groups',     ctrl.createMeterGroup);
router.get('/properties/:propertyId/meter-groups',      ctrl.listMeterGroups);

router.patch('/buildings/:buildingId',                  ctrl.updateBuilding);
router.delete('/buildings/:buildingId',                 ctrl.deleteBuilding);
router.post('/buildings/:buildingId/floors',            ctrl.createFloor);
router.get('/buildings/:buildingId/floors',             ctrl.listFloors);

router.patch('/floors/:floorId',                        ctrl.updateFloor);
router.delete('/floors/:floorId',                       ctrl.deleteFloor);
router.post('/floors/:floorId/rooms',                   ctrl.createRoom);
router.get('/floors/:floorId/rooms',                    ctrl.listRooms);

router.patch('/meter-groups/:meterGroupId',             ctrl.updateMeterGroup);
router.delete('/meter-groups/:meterGroupId',            ctrl.deleteMeterGroup);

router.get('/rooms/:roomId',                            ctrl.getRoom);
router.patch('/rooms/:roomId',                          ctrl.updateRoom);
router.delete('/rooms/:roomId',                         ctrl.deleteRoom);
router.post('/rooms/:roomId/beds',                      ctrl.createBed);
router.get('/rooms/:roomId/beds',                       ctrl.listBeds);

router.patch('/beds/:bedId',                            ctrl.updateBed);
router.delete('/beds/:bedId',                           ctrl.deleteBed);

module.exports = router;
