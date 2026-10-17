const emailBody = [
  "Hi Vicky,",
  "",
  "I wanted to reach out to see if your company has any upcoming requirements for website development, mobile apps, business automation, or any other software solutions.",
  "",
  "At Zuxxis, we help businesses turn their ideas into reality by delivering high-quality, reliable, and cost-effective technology solutions. While we’re a growing company, our team has strong technical expertise and a commitment to delivering professional results at affordable prices.",
  "",
  "Whether you’re looking to build a new website, automate repetitive tasks, develop a custom application, or improve your existing digital systems, we’d be happy to help.",
  "",
  "Have a project in mind or need help with anything development-related? Feel free to reach out. We’d love to understand your requirements and provide a solution that fits your goals and budget.",
  "",
  "You can also explore our website to learn more about us and see our work: https://zuxxis.in/",
  "",
  "Looking forward to connecting with you.",
  "",
  "Best regards,",
  "Vicky",
  "Zuxxis — Software & Automation",
  "Website: https://zuxxis.in/",
  "Phone: +91 82871 49587 | +91 70558 54557"
].join("\n");

async function run() {
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      "Authorization": "Bearer re_e42zAwjS_82FJGhtGv991pGWAJFCu4YPD",
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      from: "Zuxxis <reply@zuxxis.in>",
      to: ["vicky04804@gmail.com"],
      subject: "Quick question about your company",
      text: emailBody
    })
  });

  const data = await res.json();
  console.log("STATUS:", res.status);
  console.log("RESPONSE:", JSON.stringify(data, null, 2));
}

run().catch(console.error);
