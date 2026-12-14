// Prints every RUAVO voice clip id and sentence as JSON for generate-voice-clips.py.
import {voiceClipCatalog} from '../src/services/ruavoVoiceClips';
process.stdout.write(JSON.stringify(voiceClipCatalog(),null,1));
