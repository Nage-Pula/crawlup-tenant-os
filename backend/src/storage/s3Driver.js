'use strict';

const { randomBytes } = require('crypto');
const { assertKey, assertExt, CONTENT_TYPES } = require('./keys');

// The S3 storage driver: the same four functions as the local driver (put, openReadStream, exists, delete), so nothing else in the
// app knows which one is in use. The bucket is private. Credentials come from the default AWS credential chain (on EC2 that is the
// instance role), never from this app's settings. Every object is encrypted at rest (SSE-S3) and keeps its real content type.
// The commands and the client are passed in, so the tests run the whole driver against a fake client with no network.

function notFound(err) {
  const status = err && err.$metadata && err.$metadata.httpStatusCode;
  return status === 404 || (err && (err.name === 'NoSuchKey' || err.name === 'NotFound' || err.Code === 'NoSuchKey'));
}

function makeS3Driver({ client, bucket, prefix = '', commands }) {
  if (!bucket) throw new Error('S3_BUCKET is not set');
  if (!client) throw new Error('S3 client is missing');
  const { PutObjectCommand, GetObjectCommand, HeadObjectCommand, DeleteObjectCommand } = commands;
  const objectKey = (key) => `${prefix}${assertKey(key)}`;

  return {
    // Stores the bytes under a new random key and returns the key (without the prefix). ext is jpg, png or webp.
    async put(buffer, ext) {
      assertExt(ext);
      const key = `${randomBytes(16).toString('hex')}.${ext}`;
      await client.send(new PutObjectCommand({
        Bucket: bucket,
        Key: objectKey(key),
        Body: buffer,
        ContentType: CONTENT_TYPES[ext],
        ServerSideEncryption: 'AES256',
      }));
      return key;
    },
    // A readable stream, or null when the object is not there (deleted by the cleanup job, or never written).
    async openReadStream(key) {
      try {
        const res = await client.send(new GetObjectCommand({ Bucket: bucket, Key: objectKey(key) }));
        return res.Body || null;
      } catch (err) {
        if (notFound(err)) return null;
        throw err;
      }
    },
    async exists(key) {
      try {
        await client.send(new HeadObjectCommand({ Bucket: bucket, Key: objectKey(key) }));
        return true;
      } catch (err) {
        if (notFound(err)) return false;
        throw err;
      }
    },
    // Deleting an object that is already gone is not an error (S3 answers success for a missing key).
    async delete(key) {
      try {
        await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: objectKey(key) }));
      } catch (err) {
        if (!notFound(err)) throw err;
      }
    },
  };
}

// The real client, created only when it is needed so the AWS library is not loaded on a server that uses the local driver.
function makeRealS3Driver({ bucket, region, prefix }) {
  const sdk = require('@aws-sdk/client-s3');
  const client = new sdk.S3Client({ region });
  return makeS3Driver({
    client,
    bucket,
    prefix,
    commands: {
      PutObjectCommand: sdk.PutObjectCommand,
      GetObjectCommand: sdk.GetObjectCommand,
      HeadObjectCommand: sdk.HeadObjectCommand,
      DeleteObjectCommand: sdk.DeleteObjectCommand,
    },
  });
}

module.exports = { makeS3Driver, makeRealS3Driver };
