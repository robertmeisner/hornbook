import fs from 'node:fs';

// A recursive copy that refuses links (issue #197): on Windows a directory junction reads as a symbolic link on lstat,
// and a plain recursive copy would copy its target, such as a whole checkout, into the destination. This matches the
// refusal in the resolver's selectFiles (src/resolve.mjs). fs.cpSync calls the filter for the top folder and for every
// entry before copying it, and passes the filter's throw on.
export function copyFolder(from, to) {
  fs.cpSync(from, to, {
    recursive: true,
    filter(src) {
      if (fs.lstatSync(src).isSymbolicLink()) throw new Error(`${src} is a symbolic link or junction; refusing to copy through it`);
      return true;
    },
  });
}
