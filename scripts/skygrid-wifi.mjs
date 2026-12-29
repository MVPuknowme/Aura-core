#!/usr/bin/env node
import { checkPath, linkOptions, linkPath, meshNode, newKey, readKey } from './skygrid-mesh.mjs';
import { createServer } from 'node:http';
import { isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';
import { pathToFileURL } from 'node:url';
import { handleSkygridRequest, approvedPaths } from './wifi-routes.mjs';
import { createRecorder } from './mesh-receipt.mjs';

const port = 3000;
const routes = new Set(approvedPaths);
const privateIp = ip => isIPv4(ip) && /^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(ip);
const number = ip => ip.split('.').reduce((n, part) => n * 256 + Number(part), 0);

export function accessFor(address, interfaces) {
  if (address === '127.0.0.1') return peer => peer === address;
  if (!privateIp(address)) throw new Error('Choose the private IPv4 address assigned to your trusted Wi-Fi adapter.');
  const matches = Object.values(interfaces ?? networkInterfaces()).flat()
    .filter(adapter => !adapter.internal && adapter.address === address && adapter.family === 'IPv4');
  if (matches.length !== 1 || !isIPv4(matches[0].netmask)) throw new Error('The selected address must be assigned to exactly one local adapter.');
  const mask = number(matches[0].netmask);
  const bits = mask.toString(2);
  if (!/^1{8,32}0*$/.test(bits) || bits.length !== 32) throw new Error('Invalid local subnet mask.');
  return peer => privateIp(peer) && (number(peer) & mask) === (number(address) & mask);
}

export function meshAccess(address, peers, interfaces = networkInterfaces()) {
  if (!privateIp(address)) throw new Error('Mesh linking needs a private Wi-Fi IPv4 address.');
  const allowed = accessFor(address, interfaces);
  const local = Object.values(interfaces).flat();
  const mask = number(local.find(row => row.address === address).netmask);
  const hostBits = (~mask) >>> 0;
  for (const peer of peers) {
    const host = number(peer) & hostBits;
    if (!allowed(peer) || local.some(row => row.address === peer) ||
        (hostBits > 1 && (host === 0 || host === hostBits))) {
      throw new Error('Choose a different device on the same private subnet. No broadcast or local addresses.');
    }
  }
  return peer => peers.includes(peer) && allowed(peer);
}

// Fail closed even if a replacement adapter obtains the same address.
export function binding(address, peers, interfaces = networkInterfaces()) {
  meshAccess(address, peers, interfaces);
  for (const [name, entries] of Object.entries(interfaces)) {
    const row = entries.find(entry => entry.address === address);
    if (row) return JSON.stringify([name, row.netmask, row.mac]);
  }
  throw new Error('Local binding unavailable.');
}

export function wifiHandler(address, allowed, mesh) {
  return async (req, res) => {
    const deny = status => {
      res.writeHead(status, { 'cache-control': 'no-store', 'content-type': 'text/plain' });
      res.end('Request outside the read-only SKYGRID demo.');
    };
    if (!allowed(req.socket.remoteAddress) || req.headers.host !== address + ':' + port) return deny(403);
    if (req.method !== 'GET') return deny(405);
    if (mesh && (req.url === linkPath || req.url === checkPath)) return mesh.accept(req, res);
    if (!routes.has(req.url)) return deny(404);
    try {
      await handleSkygridRequest(req, res);
    } catch {
      if (!res.headersSent) deny(500);
      else res.destroy();
    }
  };
}

function start() {
  const [, , address, ...args] = process.argv;
  if (address === '--new-mesh-key' && args.length === 1 && args[0] && !args[0].startsWith('--')) {
    newKey(args[0]);
    console.log('Created a private group key. Copy the file securely to approved peers only.');
    return;
  }
  if (!address) throw new Error('Supply a trusted Wi-Fi IPv4 address or 127.0.0.1 for a local check.');
  const { peers, keyFile } = linkOptions(args);
  const allowed = peers.length ? meshAccess(address, peers) : accessFor(address);
  const initial = peers.length ? binding(address, peers) : null;
  const mesh = peers.length ? meshNode({
    address, peers, key: readKey(keyFile), onReport: createRecorder(),
    onError() {
      console.error('Mesh check or receipt write failed. Stopping the listener.');
      process.exitCode = 1;
      close();
    }
  }) : null;
  const server = createServer(wifiHandler(address, allowed, mesh));
  if (mesh) server.keepAliveTimeout = 15000;
  let watch;
  function close() {
    clearInterval(watch);
    try { mesh?.stop(); }
    catch {
      console.error('Cannot write the final mesh receipt.');
      process.exitCode = 1;
    }
    server.close();
    server.closeAllConnections();
  }
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
  server.on('error', err => {
    console.error('SKYGRID could not bind the selected address on port 3000.', err.code);
    process.exitCode = 1;
    close();
  });
  server.listen(port, address, () => {
    console.log('Read-only SKYGRID demo. Use only on a trusted network. Stop with Ctrl+C.');
    console.log((mesh ? 'From an approved peer, open ' : '') + 'http://' + address + ':' + port + '/health.json');
    if (!mesh) return;
    console.log('Mesh checks only. Local PNPK receipts are in ~/.skygrid/receipts.');
    mesh.start();
    watch = setInterval(() => {
      try {
        if (binding(address, peers) !== initial) throw new Error('Changed adapter.');
      }
      catch {
        console.error('Local interface or subnet changed. Stopping the mesh.');
        process.exitCode = 1;
        close();
      }
    }, 5000);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { start(); }
  catch (err) {
    if (err.code === 'ERR_SYSTEM_ERROR') console.error('Cannot inspect local network interfaces. Wi-Fi listener was not started.');
    else if (err.code === 'EEXIST') console.error('Mesh key already exists. Refusing to overwrite it.');
    else if (err.code) console.error('Cannot access the mesh key or receipt directory.', err.code);
    else console.error(err.message);
    process.exitCode = 1;
  }
}
