/**
 * Where programs a bot fetches with npm and conda live: in its workspace, the one folder that is
 * kept when the computer is started again, and so that every command finds them. npm's own place
 * belongs to the system (and through sudo it loses the way out through the gateway); conda is not
 * on the image at all, so its small single-file client is fetched the first time it is needed.
 */
const HOME = '/home/gem/workspace';
const NPM = `${HOME}/.npm-global`;
export const CONDA = `${HOME}/.conda`;

/** conda-forge's own build of micromamba, pinned to the bytes that were looked at. */
const CLIENT = {
  url: 'https://conda.anaconda.org/conda-forge/linux-64/micromamba-2.10.0-1.tar.bz2',
  sha256: 'ac4e93e4e20c41525042e7c789efc6a3a615a954dfed52afebe83ddafe4199ad',
};

// What was fetched comes last on the path: nothing takes the place of the computer's own programs.
const ENV =
  `export npm_config_prefix=${NPM} NODE_PATH=${NPM}/lib/node_modules MAMBA_ROOT_PREFIX=${CONDA}; ` +
  `export PATH="$PATH:${NPM}/bin:${CONDA}/bin"; `;

const WRAPPER = `#!/bin/sh\nexport MAMBA_ROOT_PREFIX=${CONDA} CONDA_PREFIX=${CONDA}\nexec ${CONDA}/bin/micromamba "$@"\n`;

const FETCH_CONDA =
  `if ! test -x ${CONDA}/bin/conda; then ( set -e; d=$(mktemp -d); mkdir -p ${CONDA}/conda-meta; touch ${CONDA}/conda-meta/history; ` +
  `curl -fsSL --max-time 120 -o $d/m.tar.bz2 ${CLIENT.url}; echo "${CLIENT.sha256}  $d/m.tar.bz2" | sha256sum -c --quiet -; ` +
  `tar -xjf $d/m.tar.bz2 -C ${CONDA} bin/micromamba; printf 'channels:\\n  - conda-forge\\n' > ${CONDA}/.mambarc; ` +
  `printf %s ${Buffer.from(WRAPPER).toString('base64')} | base64 -d > $d/conda; chmod +x $d/conda; ` +
  `mv $d/conda ${CONDA}/bin/conda; ln -sf conda ${CONDA}/bin/mamba; rm -rf $d ) || echo "conda could not be fetched" >&2; fi; `;

/** One argument of a program can be this long and no longer (128 KB), base64 not counted. */
const LONGEST = 100_000;

/**
 * A bot's command as its computer runs it: with what it fetched in reach, and as one script. Given
 * as it is, the computer's shell service joined the lines of a longer command its own way: one that
 * began with a comment did nothing and said it had worked, one with a line ending in ";" was a
 * syntax error, "exit 3" took the shell along, and a here-document came back in the output.
 */
export function withTools(command: string): string {
  const conda = /(^|[\s;&|(])(conda|mamba|micromamba)\s/.test(command);
  const run =
    command.length > LONGEST
      ? command
      : `bash -c "$(printf %s ${Buffer.from(command, 'utf8').toString('base64')} | base64 -d)"`;
  return `${ENV}${conda ? FETCH_CONDA : ''}${run}`;
}
