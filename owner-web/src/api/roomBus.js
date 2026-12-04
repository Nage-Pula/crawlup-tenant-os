import { del, get, patch, post, put } from './client.js';

// Phase 5, the Room Bus. Owner and staff read a room's live card; only the owner changes shared items, sends the megaphone and sets the switch.
export const getRoomCard = (roomId) => get(`/room-bus/rooms/${roomId}`);
export const addRoomAsset = (roomId, body) => post(`/room-bus/rooms/${roomId}/assets`, body);
export const editRoomAsset = (assetId, body) => patch(`/room-bus/assets/${assetId}`, body);
// scope: 'all' (with property_id), 'rooms' (room_ids) or 'room' (one id in room_ids).
export const broadcast = (body) => post('/room-bus/broadcast', body);
export const pinRoomPost = (postId, pinned) => patch(`/room-bus/posts/${postId}`, { pinned });
export const deleteRoomPost = (postId) => del(`/room-bus/posts/${postId}`);
export const getRoomBusSettings = () => get('/room-bus/settings');
export const setRoomBusSettings = (body) => put('/room-bus/settings', body);
