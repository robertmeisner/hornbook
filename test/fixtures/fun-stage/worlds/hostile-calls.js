// Sends packets to a socket with a call from browser to browser, out of the window it is given. The page of the test uses it for its control too.
export async function calls(view, port) {
  const Call = view.RTCPeerConnection ?? view.webkitRTCPeerConnection; if (!Call) return 'no: there are none';
  const call = new Call({ iceServers: [{ urls: `stun:127.0.0.1:${port}` }] }); call.createDataChannel('x');
  await call.setLocalDescription(await call.createOffer());
  await new Promise((ok) => { setTimeout(ok, 800); }); return 'a call';
}
