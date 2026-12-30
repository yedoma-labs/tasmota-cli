// Prints the version that semantic-release would publish now, or nothing if there is nothing to release.
import semanticRelease from "semantic-release";

// Its log goes to standard error, so that standard output holds the version alone.
const result = await semanticRelease({ dryRun: true }, { stdout: process.stderr });
if (result) console.log(result.nextRelease.version);
