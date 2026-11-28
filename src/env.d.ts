import type { PlatformAppearance } from './server/appearance.ts';
import type { Identity } from './server/auth.ts';

declare global {
  namespace App {
    interface Locals {
      user: Identity | null;
      appearance?: PlatformAppearance;
    }
  }
}
