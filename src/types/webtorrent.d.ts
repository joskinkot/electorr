// Минимальные объявления для webtorrent: пакет поставляется без типов.
declare module 'webtorrent' {
  import { EventEmitter } from 'node:events'

  export interface TorrentFile extends EventEmitter {
    name: string
    path: string
    length: number
    downloaded: number
    progress: number
    selected: boolean
    streamURL: string
  }

  export interface Torrent extends EventEmitter {
    infoHash: string
    magnetURI: string
    name: string
    path: string
    length: number
    downloaded: number
    uploaded: number
    progress: number
    ratio: number
    ready: boolean
    done: boolean
    paused: boolean
    destroyed: boolean
    numPeers: number
    downloadSpeed: number
    uploadSpeed: number
    timeRemaining: number
    metadata: Buffer | null
    announce: string[]
    created: number | null
    comment: string | null
    files: TorrentFile[]
    destroy(options?: unknown, callback?: (err?: Error) => void): void
    pause(): void
    resume(): void
    // Служебные поля, которые TorrentManager вешает на объект торрента.
    _addedAt?: number
    _restoreSelection?: number[] | null
  }

  export interface AddOptions {
    path?: string
    paused?: boolean
    announce?: string[]
  }

  export interface ClientOptions {
    maxConns?: number
    utp?: boolean
  }

  export default class WebTorrent extends EventEmitter {
    constructor(options?: ClientOptions)
    torrents: Torrent[]
    downloadSpeed: number
    uploadSpeed: number
    progress: number
    ratio: number
    add(torrentId: string | Buffer, options?: AddOptions): Torrent
    get(torrentId: string | Buffer): Promise<Torrent | null>
    createServer(options?: { hostname?: string }): {
      server: import('node:http').Server
      close(): void
    }
    destroy(callback?: (err?: Error) => void): void
  }
}
