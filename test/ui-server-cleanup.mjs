export function closeServer(server) {
  return new Promise(resolve => server.close(resolve));
}
