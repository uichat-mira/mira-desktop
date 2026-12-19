// Native WebContentsView paints above the renderer. Portal overlays declare
// occlusion without knowing about Browser, leases or Workbench.
const selector = '[data-native-surface-occluder], [aria-modal="true"], [role="menu"][data-state="open"], [role="listbox"][data-state="open"]';

export function observeBrowserOverlayOcclusion(root: HTMLElement, setOccluded: (value: boolean) => void) {
  const update = () => {
    const overlays = root.querySelectorAll<HTMLElement>(selector);
    setOccluded(Array.from(overlays).some((node) => !node.closest('[hidden], [aria-hidden="true"]')));
  };
  const observer = new MutationObserver(update);
  observer.observe(root, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["data-native-surface-occluder", "aria-modal", "aria-hidden", "hidden", "data-state", "role"],
  });
  update();
  return () => observer.disconnect();
}
