export interface ProgressStore {
  getBeatenTrainers(): string[];
  isBeaten(trainerId: string): boolean;
  markBeaten(trainerId: string): void;
  resetProgress(): void;
}

export const SP_PROGRESS_STORAGE_KEY = "pokemon_singleplayer_progress";

export class LocalStorageProgressStore implements ProgressStore {
  constructor(private readonly storageKey = SP_PROGRESS_STORAGE_KEY) {}

  getBeatenTrainers(): string[] {
    try {
      if (typeof window === "undefined" || !window.localStorage) return [];
      const raw = window.localStorage.getItem(this.storageKey);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed?.beatenTrainers)
        ? parsed.beatenTrainers.filter((id: unknown): id is string => typeof id === "string")
        : [];
    } catch {
      return [];
    }
  }

  isBeaten(trainerId: string): boolean {
    return this.getBeatenTrainers().includes(trainerId);
  }

  markBeaten(trainerId: string): void {
    try {
      if (typeof window === "undefined" || !window.localStorage) return;
      const current = this.getBeatenTrainers();
      if (!current.includes(trainerId)) {
        window.localStorage.setItem(
          this.storageKey,
          JSON.stringify({ beatenTrainers: [...current, trainerId] })
        );
      }
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  }

  resetProgress(): void {
    try {
      if (typeof window !== "undefined" && window.localStorage) {
        window.localStorage.removeItem(this.storageKey);
      }
    } catch {
      // Ignore storage errors
    }
  }
}

export const defaultProgressStore: ProgressStore = new LocalStorageProgressStore();
