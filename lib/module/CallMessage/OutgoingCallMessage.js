function _defineProperty(obj, key, value) { if (key in obj) { Object.defineProperty(obj, key, { value: value, enumerable: true, configurable: true, writable: true }); } else { obj[key] = value; } return obj; }

/**
 * Copyright © 2022 Twilio, Inc. All rights reserved. Licensed under the Twilio
 * license.
 *
 * See LICENSE in the project root for license information.
 */
import { Constants } from '../constants';
import { NativeEventEmitter, setTimeout } from '../common';
import { constructTwilioError } from '../error/utility';
import { IncomingCallMessage } from './IncomingCallMessage';
/**
 * Defines strict typings for all events emitted by
 * {@link (OutgoingCallMessage:class) | OutgoingCallMessage objects}.
 *
 * @remarks
 * Note that the `on` function is an alias for the `addListener` function.
 * They share identical functionality and either may be used interchangeably.
 *
 * - See also the {@link CallMessage} interface.
 * - See also the {@link IncomingCallMessage} class.
 * - See also the {@link (OutgoingCallMessage:namespace)} namespace.
 *
 * @public
 */

/**
 * CallMessage API is in beta.
 *
 * Provides access to information about a outgoingCallMessage, including the call
 * message content, contentType, messageType, and voiceEventSid
 *
 * @remarks
 * Note that the outgoingCallMessage information is fetched as soon as possible from the
 * native layer, but there is no guarantee that all information is immediately
 * available. Methods such as `OutgoingCallMessage.getContent` or `OutgoingCallMessage.getSid`
 * may return `undefined`.
 *
 * As outgoingCallMessage events are received from the native layer, outgoingCallMessage information will
 * propagate from the native layer to the JS layer and become available.
 * Therefore, it is good practice to read information from the outgoingCallMessage after an
 * event occurs, or as events occur.
 *
 * - See the {@link (OutgoingCallMessage:namespace).Event} enum for events emitted by `OutgoingCallMessage`
 *   objects.
 * - See the {@link (OutgoingCallMessage:interface) | OutgoingCallMessage interface} for overloaded event listening
 *   metods.
 * - See the {@link (OutgoingCallMessage:namespace) | OutgoingCallMessage namespace} for types and enumerations
 *   used by this class.
 *
 * @public
 */
export class OutgoingCallMessage extends IncomingCallMessage {
  /**
   * Handlers for native OutgoingCallMessage events. Set upon construction so we can
   * dynamically bind events to handlers.
   *
   * @privateRemarks
   * This is done by the constructor so this mapping isn't made every time the
   * {@link (OutgoingCallMessage:class)._handleNativeEvent} function is invoked.
   */

  /**
   * The subscription to native call message events. It is removed once the
   * `Sent` or `Failure` outcome arrives, because the outcome is the last event
   * for this message.
   */

  /**
   * Constructor for the {@link (OutgoingCallMessage:class)} class. This should
   * not be invoked by third-party code.
   *
   * @param nativeEventSubscription - A subscription that already forwards
   * native call message events to this message. When it is omitted, the
   * message subscribes itself.
   *
   * @internal
   */
  constructor({
    content,
    contentType,
    messageType,
    voiceEventSid
  }, nativeEventSubscription) {
    super({
      content,
      contentType,
      messageType,
      voiceEventSid
    });

    _defineProperty(this, "_nativeEventHandler", void 0);

    _defineProperty(this, "_nativeEventSubscription", void 0);

    _defineProperty(this, "_handleNativeEvent", nativeCallMessageEvent => {
      const {
        type
      } = nativeCallMessageEvent;
      const handler = this._nativeEventHandler[type];

      if (typeof handler === 'undefined') {
        throw new Error(`Unknown callMessage event type received from the native layer: "${type}"`);
      }

      if (this.getSid() === nativeCallMessageEvent.voiceEventSid) {
        handler(nativeCallMessageEvent);
      }
    });

    _defineProperty(this, "_handleFailureEvent", nativeCallMessageEvent => {
      if (nativeCallMessageEvent.type !== Constants.CallEventMessageFailure) {
        throw new Error('Incorrect "outgoingCallMessage#Failure" handler called for type' + `"${nativeCallMessageEvent.type}`);
      }

      const {
        message,
        code
      } = nativeCallMessageEvent.error;
      const error = constructTwilioError(message, code);

      this._nativeEventSubscription.remove();

      this.emit(OutgoingCallMessage.Event.Failure, error);
    });

    _defineProperty(this, "_handleSentEvent", nativeCallMessageEvent => {
      if (nativeCallMessageEvent.type !== Constants.CallEventMessageSent) {
        throw new Error('Incorrect "outgoingCallMessage#Sent" handler called for type' + `"${nativeCallMessageEvent.type}"`);
      }

      this._nativeEventSubscription.remove();

      this.emit(OutgoingCallMessage.Event.Sent);
    });

    this._nativeEventHandler = {
      /**
       * Sending Call Message State
       */
      [Constants.CallEventMessageFailure]: this._handleFailureEvent,
      [Constants.CallEventMessageSent]: this._handleSentEvent
    };
    this._nativeEventSubscription = nativeEventSubscription !== null && nativeEventSubscription !== void 0 ? nativeEventSubscription : NativeEventEmitter.addListener(Constants.ScopeCallMessage, this._handleNativeEvent);
  }
  /**
   * This intermediate native callMessage event handler acts as a "gate".
   * @param nativeCallMessageEvent - A callMessage event directly from the native layer.
   */


}
/**
 * Sends a call message through `sendNativeMessage` and returns the
 * `OutgoingCallMessage` for it.
 *
 * @remarks
 * On the New Architecture, the Codegen event emitter delivers a native event
 * only to the listeners that exist when the native layer emits it. The native
 * layer can emit the outcome before `sendNativeMessage` resolves in JS, which
 * is before the `OutgoingCallMessage` exists. Therefore, this function
 * subscribes before the native send, and the subscription then becomes the
 * subscription of the `OutgoingCallMessage`.
 *
 * Events are held until a later task, like `PreflightTest` flushes its events
 * on iOS. That way, the caller can bind its listeners to the returned
 * `OutgoingCallMessage` first.
 *
 * @internal
 */

export async function sendOutgoingCallMessage(messageInfo, sendNativeMessage) {
  let outgoingCallMessage;
  let isHolding = true;
  const heldEvents = [];

  const handleNativeEvent = nativeCallMessageEvent => {
    var _outgoingCallMessage;

    return (_outgoingCallMessage = outgoingCallMessage) === null || _outgoingCallMessage === void 0 ? void 0 : _outgoingCallMessage['_handleNativeEvent'](nativeCallMessageEvent);
  };

  const subscription = NativeEventEmitter.addListener(Constants.ScopeCallMessage, nativeCallMessageEvent => {
    if (isHolding) {
      heldEvents.push(nativeCallMessageEvent);
    } else {
      handleNativeEvent(nativeCallMessageEvent);
    }
  });
  let voiceEventSid;

  try {
    voiceEventSid = await sendNativeMessage();
  } catch (error) {
    subscription.remove();
    throw error;
  }

  outgoingCallMessage = new OutgoingCallMessage({ ...messageInfo,
    voiceEventSid
  }, subscription);
  setTimeout(() => {
    isHolding = false;
    heldEvents.forEach(handleNativeEvent);
  });
  return outgoingCallMessage;
}
/**
 * Namespace for enumerations and types used by
 * {@link (OutgoingCallMessage:class) | OutgoingCallMessage objects}.
 *
 * @remarks
 *  - See also the {@link (OutgoingCallMessage:class) | OutgoingCallMessage class}.
 *  - See also the {@link (OutgoingCallMessage:interface) | OutgoingCallMessage interface}.
 *
 * @public
 */

(function (_OutgoingCallMessage) {
  let Event;

  (function (Event) {
    Event["Failure"] = "failure";
    Event["Sent"] = "sent";
  })(Event || (Event = {}));

  _OutgoingCallMessage.Event = Event;
  let Listener;

  (function (_Listener) {})(Listener || (Listener = _OutgoingCallMessage.Listener || (_OutgoingCallMessage.Listener = {})));
})(OutgoingCallMessage || (OutgoingCallMessage = {}));
//# sourceMappingURL=OutgoingCallMessage.js.map