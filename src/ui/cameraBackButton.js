export function syncCameraBackButton(cameraSystem) {
  if (typeof document === 'undefined') return;
  const button = document.getElementById?.('btn-camera-back');
  if (button) {
    button.hidden = !(cameraSystem?.isGazeActive?.() || cameraSystem?.isPovModified?.());
  }
}
