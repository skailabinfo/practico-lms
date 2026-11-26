import type { Identity } from './server/auth.ts';

declare global {
  namespace App {
    interface Locals {
      user: Identity | null;
    }
  }
}
