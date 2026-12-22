// Armazenamento de saves: arquivo (atômico) e memória (testes).

import { mkdir, open, readFile, rename } from 'node:fs/promises';
import path from 'node:path';

export interface SaveStorage {
  read(name: string): Promise<string | null>;
  write(name: string, data: string): Promise<void>;
}

/** Grava de forma atômica: escreve em arquivo temporário, sincroniza e renomeia sobre o destino. */
export class FileSaveStorage implements SaveStorage {
  private tempCounter = 0;

  constructor(private readonly directory: string) {}

  private resolve(name: string): string {
    return path.join(this.directory, name);
  }

  async read(name: string): Promise<string | null> {
    try {
      return await readFile(this.resolve(name), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  async write(name: string, data: string): Promise<void> {
    await mkdir(this.directory, { recursive: true });
    const target = this.resolve(name);
    this.tempCounter += 1;
    const temp = `${target}.${process.pid}.${this.tempCounter}.tmp`;
    const handle = await open(temp, 'w');
    try {
      await handle.writeFile(data, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temp, target);
  }
}

/** Armazenamento em memória para testes unitários. */
export class MemorySaveStorage implements SaveStorage {
  readonly files = new Map<string, string>();

  async read(name: string): Promise<string | null> {
    return this.files.get(name) ?? null;
  }

  async write(name: string, data: string): Promise<void> {
    this.files.set(name, data);
  }
}
