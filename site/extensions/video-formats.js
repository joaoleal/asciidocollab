'use strict'

// Offers every video in two formats. A page names the MP4 (`video::{media}/git.mp4[]`), and the
// browser gets the WebM of the same name first: some browsers, mostly on Linux, cannot play H.264,
// and older versions of Safari cannot play WebM.
const VIDEO = /<video src="([^"]+)\.mp4"([^>]*)>/g

module.exports.register = (registry) => {
  registry.postprocessor(function () {
    this.process((_document, output) =>
      output.replace(
        VIDEO,
        '<video$2>\n<source src="$1.webm" type="video/webm">\n<source src="$1.mp4" type="video/mp4">'
      )
    )
  })
}
