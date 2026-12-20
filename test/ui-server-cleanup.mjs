export function closeServer(server) {
  return new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
    // An unfinished request can otherwise hold the close callback open.
    server.closeAllConnections();
  });
}
