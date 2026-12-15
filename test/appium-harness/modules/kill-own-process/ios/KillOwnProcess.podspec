Pod::Spec.new do |s|
  s.name           = 'KillOwnProcess'
  s.version        = '1.0.0'
  s.summary        = 'Test-only harness module that kills the app process.'
  s.license        = 'Apache-2.0'
  s.author         = 'Twilio'
  s.homepage       = 'https://github.com/twilio/twilio-voice-react-native'
  s.platforms      = { :ios => '15.1' }
  s.source         = { git: 'https://github.com/twilio/twilio-voice-react-native.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }

  s.source_files = '**/*.swift'
end
