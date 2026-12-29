import { getProject } from '@theatre/core';

const project = getProject('Blender Web');
export const mainAnimationSheet = project.sheet('Main Scene');

let studioInitialized = false;

/**
 * Load Theatre Studio only when the user opens animation tools.
 * The core project/sheet is ready for future object and camera tracks.
 */
export async function openTheatreStudio(): Promise<void> {
  if (studioInitialized) return;
  const { default: studio } = await import('@theatre/studio');
  studio.initialize();
  studioInitialized = true;
}
