/**
 * Stable loaders for below-the-fold / interaction-only chunks. Keeping them
 * in one tiny module lets the page preload the same chunk the component will
 * request, without racing two separate import specifiers.
 */
export const loadFocusDialog = () =>
  import("@/app/components/dashboard/FocusDialog").then((module) => ({
    default: module.FocusDialog,
  }));

export const loadFeedbackDialog = () =>
  import("@/app/components/FeedbackDialog");

export const loadCameraModal = () =>
  import("@/app/components/CameraModal");

export const loadMobileLayersDrawerPanel = () =>
  import("@/app/components/dashboard/MobileLayersDrawerPanel").then((module) => ({
    default: module.MobileLayersDrawerPanel,
  }));
