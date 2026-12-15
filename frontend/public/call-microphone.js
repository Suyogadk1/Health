// Forward fixed-size mono frames without routing the microphone to the speakers.
class MindCareMicrophone extends AudioWorkletProcessor {
  frame = new Float32Array(2048);
  offset = 0;
  process(inputs) {
    for (const sample of inputs[0]?.[0] || []) {
      this.frame[this.offset++] = sample;
      if (this.offset === this.frame.length) {
        this.port.postMessage(this.frame, [this.frame.buffer]);
        this.frame = new Float32Array(2048);
        this.offset = 0;
      }
    }
    return true;
  }
}
registerProcessor("mindcare-microphone", MindCareMicrophone);
