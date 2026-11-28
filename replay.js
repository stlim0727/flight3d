(async function replayApproach() {
  const frame=document.querySelector('iframe'),status=document.querySelector('[role=status]');
  const wait=ms=>new Promise(r=>setTimeout(r,ms));
  try {
    frame.focus();
    frame.addEventListener('load',()=>frame.focus(),{once:true});
    for(let i=0;!frame.contentWindow.sim?.startupReady;i++){
      if(i>240)throw Error('시뮬레이터 시작 시간 초과');
      await wait(500);
    }
    const {sim}=frame.contentWindow;
    sim.setTimeOfDay(12,{persist:false});
    sim.cameraSystem.chasePitch=-0.55;
    frame.contentWindow.focus();
    let stable=0,previous='';
    for(let i=0;stable<3;i++) {
      if(i>180)throw Error('지도 타일 대기 시간 초과');
      await wait(1000);
      const b=sim.geographicBuildingLayer,t=sim.currentTerrain.openWorld;
      const ready=b && t && b.tiles.size===b.wantedTiles?.length && [...b.tiles.values()].some(v=>v.mesh)
        && !b.pending && !b.pendingOverview && !t.pending.size && !t.pendingDetail && !t.pendingImagery && !t.pendingWater;
      const keys=b && JSON.stringify([[...b.tiles.keys()].sort(),[...b.overviewTiles.keys()].sort()]);
      stable=ready && previous===keys ? stable+1:0;
      previous=keys;
    }
    status.textContent='정북으로 240m 이동 중';
    for(let i=1;i<=120;i++) {
      await new Promise(r=>frame.contentWindow.requestAnimationFrame(r));
      sim.position.z=-2*i;
      sim.renderPose.reset(sim.position,sim.quaternion);
      sim.aircraft.group.position.copy(sim.position);
      sim.aircraft.group.updateMatrixWorld(true);
      sim.cameraSystem.snapToTarget(sim.aircraft.group);
    }
    status.textContent='경로 끝 · '+sim.position.y+'m · 정오 · 추적 카메라';
  } catch(error) { status.textContent=error.message; }
})();
