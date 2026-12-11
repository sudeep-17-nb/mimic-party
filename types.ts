export interface PlayerView { id: string; name: string; avatar: string; ready: boolean; score: number; connected: boolean; submitted: boolean }
export interface ResultRow { id: string; name: string; avatar: string; similarity: number; bonus: number; points: number; submitted: boolean }
export interface RoomState {
  now: number; code: string; hostId: string; isPublic: boolean;
  phase: 'lobby' | 'listen' | 'record' | 'scoring' | 'results' | 'over';
  packId: string | null; packName: string | null; rounds: number; round: number; totalRounds: number; endsAt: number | null;
  clip: { id: string; duration: number } | null; results: { title: string; rows: ResultRow[] } | null;
  final: { id: string; name: string; avatar: string; score: number }[] | null; players: PlayerView[];
}
export interface PackInfo { id: string; name: string; description: string; clipCount: number }
export interface AdminClip { id: string; title: string; mime: string; duration: number; size: number }
export interface AdminPack { id: string; name: string; description: string; published: boolean; clips: AdminClip[] }
