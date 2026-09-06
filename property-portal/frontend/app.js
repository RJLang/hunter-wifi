const state = {
  system: null,
  status: null,
  map: null,
};

const qs = new URLSearchParams(window.location.search);
if (qs.get('kiosk') === '1') {
  document.body.classList.add('kiosk');
  if (document.documentElement.requestFullscreen) {
    document.documentElement.requestFullscreen().catch(() => undefined);
  }
}

function switchView(name) {
  document.querySelectorAll('.nav-item').forEach((button) => {
    button.classList.toggle('active', button.dataset.target === name);
  });
  document.querySelectorAll('.view').forEach((view) => {
    view.classList.toggle('active', view.id === name);
  });
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error || 'Request failed');
  }
  return payload;
}

async function refreshSystem() {
  try {
    const system = await api('/api/system');
    const status = await api('/api/status');
    const map = await api('/api/map');
    const camera = system.camera && system.camera.ok ? system.camera : await api('/api/camera/status');
    state.system = system;
    state.status = status;
    state.map = map;

    document.getElementById('systemStatus').textContent = status.ok ? 'Online' : 'Offline';
    document.getElementById('controllerAddress').textContent = system.controller_url || 'Unknown';
    document.getElementById('mapStatus').textContent = map && map.name ? map.name : 'No saved map';
    document.getElementById('nvrStatus').textContent = system.nvr ? 'Configured' : 'Not configured';
    document.getElementById('sprinklerState').textContent = status.ok ? `Active zone: ${status.active_zone ?? 'none'} / busy: ${status.busy ? 'yes' : 'no'}` : 'Controller unavailable';
    document.getElementById('statusDump').textContent = JSON.stringify(status, null, 2);
    document.getElementById('nvrLink').textContent = system.nvr || 'No configured NVR URL.';

    const preview = document.getElementById('cameraPreview');
    const cameraStatus = document.getElementById('cameraStatus');
    if (camera && camera.ok && camera.stream_mjpg) {
      preview.src = camera.stream_mjpg;
      preview.style.display = 'block';
      cameraStatus.textContent = 'Camera bridge active';
    } else {
      preview.src = '';
      preview.style.display = 'none';
      cameraStatus.textContent = camera && camera.error ? `Camera unavailable: ${camera.error}` : 'No local camera bridge configured.';
    }
  } catch (error) {
    document.getElementById('systemStatus').textContent = 'Error';
    document.getElementById('sprinklerState').textContent = error.message;
    document.getElementById('statusDump').textContent = JSON.stringify({ ok: false, error: error.message }, null, 2);
  }
}

document.querySelectorAll('.nav-item').forEach((button) => {
  button.addEventListener('click', () => {
    if (button.dataset.target === 'map') {
      window.location.assign('/mapper/');
      return;
    }
    switchView(button.dataset.target);
  });
});

document.getElementById('refreshButton').addEventListener('click', refreshSystem);
document.getElementById('kioskToggle').addEventListener('click', () => {
  const kiosk = !document.body.classList.contains('kiosk');
  document.body.classList.toggle('kiosk', kiosk);
  if (kiosk && document.documentElement.requestFullscreen) {
    document.documentElement.requestFullscreen().catch(() => undefined);
  }
});

document.getElementById('openCameraDashboard').addEventListener('click', () => {
  window.location.assign('http://localhost:8090/?mode=live');
});

document.getElementById('allOffButton').addEventListener('click', async () => {
  try {
    const response = await api('/api/sprinklers/off', { method: 'POST' });
    alert(response.ok ? 'Controller requested to turn all zones off.' : `Off request failed: ${response.error}`);
    refreshSystem();
  } catch (error) {
    alert(error.message);
  }
});

document.getElementById('runZoneButton').addEventListener('click', async () => {
  const zone = Number(document.getElementById('zoneInput').value);
  const seconds = Number(document.getElementById('secondsInput').value);
  const confirmed = window.confirm(`Run zone ${zone} for ${seconds} seconds?`);
  if (!confirmed) {
    return;
  }

  try {
    const response = await api('/api/sprinklers/run', {
      method: 'POST',
      body: JSON.stringify({ zone, seconds, confirm: true }),
    });
    alert(response.ok ? `Zone ${zone} run started.` : response.error);
    refreshSystem();
  } catch (error) {
    alert(error.message);
  }
});

refreshSystem();
setInterval(refreshSystem, 30000);
