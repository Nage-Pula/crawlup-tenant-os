'use strict';

const svc = require('./properties.service');
const { contextFromRequest } = require('../audit/audit.service');

function handleError(err, res, next) {
  if (err.status && err.publicMessage) {
    return res.status(err.status).json({ error: err.publicMessage, ...(err.extra || {}) });
  }
  return next(err);
}

function aid(req) {
  return req.context.ownerAccountId;
}

function ctx(req) {
  return contextFromRequest(req);
}

async function createProperty(req, res, next) {
  try {
    const result = await svc.createProperty(aid(req), req.body, ctx(req));
    return res.status(201).json(result);
  } catch (err) { return handleError(err, res, next); }
}

async function listProperties(req, res, next) {
  try {
    const properties = await svc.listProperties(aid(req));
    return res.json({ properties });
  } catch (err) { return handleError(err, res, next); }
}

async function getProperty(req, res, next) {
  try {
    const property = await svc.getProperty(aid(req), req.params.propertyId);
    return res.json({ property });
  } catch (err) { return handleError(err, res, next); }
}

async function getPropertyStructure(req, res, next) {
  try {
    const result = await svc.getPropertyStructureService(aid(req), req.params.propertyId);
    return res.json(result);
  } catch (err) { return handleError(err, res, next); }
}

async function getConfig(req, res, next) {
  try {
    return res.json(await svc.getConfig(aid(req), req.params.propertyId));
  } catch (err) { return handleError(err, res, next); }
}

async function updateConfig(req, res, next) {
  try {
    return res.json(await svc.updateConfig(aid(req), req.params.propertyId, req.body, ctx(req)));
  } catch (err) { return handleError(err, res, next); }
}

async function getDashboard(req, res, next) {
  try {
    return res.json(await svc.getDashboard(aid(req), req.query));
  } catch (err) { return handleError(err, res, next); }
}

async function updateProperty(req, res, next) {
  try {
    const property = await svc.updateProperty(aid(req), req.params.propertyId, req.body, ctx(req));
    return res.json({ property });
  } catch (err) { return handleError(err, res, next); }
}

async function deleteProperty(req, res, next) {
  try {
    await svc.deleteProperty(aid(req), req.params.propertyId, ctx(req));
    return res.json({ deleted: true });
  } catch (err) { return handleError(err, res, next); }
}

async function createBuilding(req, res, next) {
  try {
    const building = await svc.createBuilding(aid(req), req.params.propertyId, req.body, ctx(req));
    return res.status(201).json({ building });
  } catch (err) { return handleError(err, res, next); }
}

async function listBuildings(req, res, next) {
  try {
    const buildings = await svc.listBuildings(aid(req), req.params.propertyId);
    return res.json({ buildings });
  } catch (err) { return handleError(err, res, next); }
}

async function updateBuilding(req, res, next) {
  try {
    const building = await svc.updateBuilding(aid(req), req.params.buildingId, req.body, ctx(req));
    return res.json({ building });
  } catch (err) { return handleError(err, res, next); }
}

async function deleteBuilding(req, res, next) {
  try {
    await svc.deleteBuilding(aid(req), req.params.buildingId, ctx(req));
    return res.json({ deleted: true });
  } catch (err) { return handleError(err, res, next); }
}

async function createFloor(req, res, next) {
  try {
    const floor = await svc.createFloor(aid(req), req.params.buildingId, req.body, ctx(req));
    return res.status(201).json({ floor });
  } catch (err) { return handleError(err, res, next); }
}

async function listFloors(req, res, next) {
  try {
    const floors = await svc.listFloors(aid(req), req.params.buildingId);
    return res.json({ floors });
  } catch (err) { return handleError(err, res, next); }
}

async function updateFloor(req, res, next) {
  try {
    const floor = await svc.updateFloor(aid(req), req.params.floorId, req.body, ctx(req));
    return res.json({ floor });
  } catch (err) { return handleError(err, res, next); }
}

async function deleteFloor(req, res, next) {
  try {
    await svc.deleteFloor(aid(req), req.params.floorId, ctx(req));
    return res.json({ deleted: true });
  } catch (err) { return handleError(err, res, next); }
}

async function createMeterGroup(req, res, next) {
  try {
    const meter_group = await svc.createMeterGroup(aid(req), req.params.propertyId, req.body, ctx(req));
    return res.status(201).json({ meter_group });
  } catch (err) { return handleError(err, res, next); }
}

async function listMeterGroups(req, res, next) {
  try {
    const meter_groups = await svc.listMeterGroups(aid(req), req.params.propertyId);
    return res.json({ meter_groups });
  } catch (err) { return handleError(err, res, next); }
}

async function updateMeterGroup(req, res, next) {
  try {
    const meter_group = await svc.updateMeterGroup(aid(req), req.params.meterGroupId, req.body, ctx(req));
    return res.json({ meter_group });
  } catch (err) { return handleError(err, res, next); }
}

async function deleteMeterGroup(req, res, next) {
  try {
    await svc.deleteMeterGroup(aid(req), req.params.meterGroupId, ctx(req));
    return res.json({ deleted: true });
  } catch (err) { return handleError(err, res, next); }
}

async function createRoom(req, res, next) {
  try {
    const result = await svc.createRoom(aid(req), req.params.floorId, req.body, ctx(req));
    return res.status(201).json(result);
  } catch (err) { return handleError(err, res, next); }
}

async function listRooms(req, res, next) {
  try {
    const rooms = await svc.listRooms(aid(req), req.params.floorId);
    return res.json({ rooms });
  } catch (err) { return handleError(err, res, next); }
}

async function getRoom(req, res, next) {
  try {
    const result = await svc.getRoom(aid(req), req.params.roomId);
    return res.json(result);
  } catch (err) { return handleError(err, res, next); }
}

async function updateRoom(req, res, next) {
  try {
    const room = await svc.updateRoom(aid(req), req.params.roomId, req.body, ctx(req));
    return res.json({ room });
  } catch (err) { return handleError(err, res, next); }
}

async function deleteRoom(req, res, next) {
  try {
    await svc.deleteRoom(aid(req), req.params.roomId, ctx(req));
    return res.json({ deleted: true });
  } catch (err) { return handleError(err, res, next); }
}

async function createBed(req, res, next) {
  try {
    const bed = await svc.createBed(aid(req), req.params.roomId, req.body, ctx(req));
    return res.status(201).json({ bed });
  } catch (err) { return handleError(err, res, next); }
}

async function listBeds(req, res, next) {
  try {
    const beds = await svc.listBeds(aid(req), req.params.roomId);
    return res.json({ beds });
  } catch (err) { return handleError(err, res, next); }
}

async function updateBed(req, res, next) {
  try {
    const bed = await svc.updateBed(aid(req), req.params.bedId, req.body, ctx(req));
    return res.json({ bed });
  } catch (err) { return handleError(err, res, next); }
}

async function deleteBed(req, res, next) {
  try {
    await svc.deleteBed(aid(req), req.params.bedId, ctx(req));
    return res.json({ deleted: true });
  } catch (err) { return handleError(err, res, next); }
}

module.exports = {
  createProperty, listProperties, getProperty, getPropertyStructure, updateProperty, deleteProperty,
  getConfig, updateConfig, getDashboard,
  createBuilding, listBuildings, updateBuilding, deleteBuilding,
  createFloor, listFloors, updateFloor, deleteFloor,
  createMeterGroup, listMeterGroups, updateMeterGroup, deleteMeterGroup,
  createRoom, listRooms, getRoom, updateRoom, deleteRoom,
  createBed, listBeds, updateBed, deleteBed,
};
