const { withPodfile } = require('expo/config-plugins');

// Firebase's iOS SDK can be consumed through Swift Package Manager or through
// CocoaPods. @react-native-firebase/app v26 defaults to SPM, and this flag sends
// it back to pods, which is what lets the Firebase pods link statically with the
// rest of the project. The flag is read by firebase_spm.rb while pods are being
// DECLARED, so it has to exist before any target block -- set it after the first
// target opens and it has already been read as unset.
const FLAG = '$RNFirebaseDisableSPM = true';

// Where the flag goes, in order of preference:
//   1. straight after prepare_react_native_project!, which is what
//      @react-native-firebase/app's own withIosDisableSPM uses and is therefore
//      the placement upstream tests against; it sits above every target.
//   2. before the first `target` line, if that call is ever absent.
const AFTER_PREPARE = /^\s*prepare_react_native_project!.*$/m;
const FIRST_TARGET = /^\s*target\s/m;

// NOTE: @react-native-firebase/app can do this itself, given
// ["@react-native-firebase/app", { "ios": { "disableSPM": true } }]. This plugin
// exists as a separate, explicit step instead. It is deliberately written not to
// collide with that one: upstream brackets its insert with the generateCode tag
// "@react-native-firebase/app-disableSPM" and REMOVES that block whenever the
// prop is not true, so an untagged line written here is not something upstream
// will strip. If the prop is ever switched on as well, the duplicate is caught
// by the includes() check below and only one line is ever written.
function addDisableSpm(contents) {
  if (contents.includes(FLAG)) {
    return contents;
  }

  const prepare = contents.match(AFTER_PREPARE);
  if (prepare) {
    const at = prepare.index + prepare[0].length;
    return contents.slice(0, at) + '\n\n' + FLAG + contents.slice(at);
  }

  const target = contents.match(FIRST_TARGET);
  if (target) {
    return contents.slice(0, target.index) + FLAG + '\n\n' + contents.slice(target.index);
  }

  // Neither anchor present. Prepending is still correct -- the only requirement
  // is "above every target" -- and a Podfile with no target at all is not one
  // this plugin can make worse.
  return FLAG + '\n\n' + contents;
}

module.exports = function withEjazzRNFirebaseNoSpm(config) {
  return withPodfile(config, (modConfig) => {
    modConfig.modResults.contents = addDisableSpm(modConfig.modResults.contents);
    return modConfig;
  });
};

module.exports.addDisableSpm = addDisableSpm;
