import { Injectable } from '@nestjs/common';
import { WebSocket } from 'ws';

export const BUFFER_LIMIT = 256 * 1024;
export const FRAME_SIZE = 64 * 1024;

export function sendBounded(peer: WebSocket, data: string | Buffer) {
  if (peer.readyState !== WebSocket.OPEN) return false;
  if (peer.bufferedAmount > BUFFER_LIMIT) {
    peer.close(4008, 'slow reader');
    return false;
  }
  peer.send(data);
  return true;
}

@Injectable()
export class Hub {
  readonly clients = new Set<WebSocket>();

  join(socket: WebSocket) {
    this.clients.add(socket);
    socket.on('close', () => this.clients.delete(socket));
  }

  broadcast(data: string) {
    for (const client of this.clients) sendBounded(client, data);
  }
}
