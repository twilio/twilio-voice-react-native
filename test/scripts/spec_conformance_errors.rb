# A missing or renamed spec method, or a spec method with a wrong parameter
# type, builds with at most a warning and can fail at runtime.
# `add_spec_conformance_errors` fails the SDK pod build on those warnings
# instead. A parameter typed `id` still builds.
#
# The flags apply to the whole SDK pod. A missing `@required` method of any
# protocol that the SDK adopts, such as `TVOCallDelegate` or
# `CXProviderDelegate`, also fails the build. So does a wrong parameter type on
# any method that the SDK declares and implements.
#
# Call `add_spec_conformance_errors(installer)` in `post_install`, after
# `react_native_post_install`. The bare test apps make this call from their
# Podfiles. test/plugins/withSpecConformanceErrors.js adds the call to the
# Podfiles that the Expo test apps generate.
# test/scripts/check-ios-spec-conformance.sh checks that a renamed spec method
# and a wrong parameter type each fail the build.

SPEC_CONFORMANCE_ERROR_FLAGS = [
  '-Werror=protocol',
  '-Werror=method-signatures',
  '-Werror=mismatched-parameter-types',
].freeze

# Both keys are set because the SDK sources are Objective-C++. The flags are
# appended, so the -DNDEBUG that `react_native_post_install` sets in Release
# stays.
def add_spec_conformance_errors(installer)
  installer.pods_project.targets.each do |target|
    next unless target.name == 'twilio-voice-react-native'
    target.build_configurations.each do |build_config|
      ['OTHER_CFLAGS', 'OTHER_CPLUSPLUSFLAGS'].each do |key|
        existing = build_config.build_settings[key] || '$(inherited)'
        build_config.build_settings[key] =
          (Array(existing) + SPEC_CONFORMANCE_ERROR_FLAGS).join(' ')
      end
    end
  end
end
