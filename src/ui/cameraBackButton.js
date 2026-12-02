export function syncCameraBackButton(cameraSystem, flightUi = null) {
  if (typeof document === 'undefined') return;
  const button = document.getElementById?.('btn-camera-back');
  if (button) {
    const nextHidden = !(cameraSystem?.isGazeActive?.() || cameraSystem?.isPovModified?.());
    if (button.hidden !== nextHidden) {
      button.hidden = nextHidden;
      flightUi?.requestLayout?.();
    }
  }
}
