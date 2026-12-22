import type {ExtensionAPI, RegisteredCommand} from '@earendil-works/pi-coding-agent';

export type DaveCommandGroup = Omit<RegisteredCommand, 'name' | 'sourceInfo' | 'getArgumentCompletions'> & {
  getArgumentCompletions?: (prefix: string) => {value: string; label: string; description?: string}[] | null;
};
const root = 'pi-dave:command-root';
const groups = 'pi-dave:command-groups';

export function registerDaveCommandRoot(pi: ExtensionAPI): void {
  pi.events?.on(root, reply => { if (typeof reply === 'function') reply(); });
}

export function daveCommandGroups(pi: ExtensionAPI): Map<string, DaveCommandGroup> {
  const available = new Map<string, DaveCommandGroup>();
  pi.events?.emit(groups, (name: string, group: DaveCommandGroup) => available.set(name, group));
  return available;
}

/** Look for the root after all extensions have loaded, including independent npm copies. */
export function registerDaveCommandGroup(
  pi: ExtensionAPI, name: string, group: DaveCommandGroup, standalone: () => void,
): () => boolean {
  if (!pi.events) {
    standalone();
    return () => false;
  }
  pi.events.on(groups, reply => { if (typeof reply === 'function') reply(name, group); });
  return () => {
    let hosted = false;
    pi.events.emit(root, () => { hosted = true; });
    if (!hosted) standalone();
    return hosted;
  };
}
