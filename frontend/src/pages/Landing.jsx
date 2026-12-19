import Icon from '../components/Icon.jsx';
import Logo from '../components/Logo.jsx';
import Scene from '../components/Scene.jsx';
import { QtyBar } from '../components/RunTracker.jsx';

// Illustration only (labelled as such on the page): the 20-claimed, 8-delivered scenario drawn with the real tracker.
const EXAMPLE = {
  id: 'example',
  balance: { claimed: 20, delivered: 8, returned: 0, released: 0, reserved: 0, carried: 12, balanced: true },
};

const ROLES = [
  ['stock', 'Collection centre', 'Record donations, see what is in stock, and spot the delivery that cannot close.'],
  ['home', 'Shelter', 'Say what you need, change it when things change, and count what actually arrives.'],
  ['van', 'Volunteer', 'Claim a delivery, collect it, hand it over, and tell the system what really happened.'],
];

export default function Landing({ hasSession }) {
  return (
    <>
      <div className="hero">
        <header className="hero__bar">
          <Logo inverse />
          <a className="hero__link" href="#/demo">{hasSession ? 'Back to my demo' : 'Try the demo'}</a>
        </header>
        <div className="hero__inner">
          <div className="hero__copy">
            <h1>Every blanket, accounted for.</h1>
            <p className="hero__lead">
              Winter donations travel from a collection centre to a shelter on a volunteer's scooter. When a shelter changes its mind
              mid-route, most tallies quietly lose the difference. This one doesn't let a delivery close until every item is delivered,
              returned or released.
            </p>
            <div className="hero__actions">
              <a className="btn btn--primary btn--large" href="#/guide">
                Start guided demo <Icon name="arrow" size={20} />
              </a>
              <a className="btn btn--outline btn--large" href="#/demo">Explore the application</a>
              <a className="hero__link" href="#how">How it works</a>
            </div>
          </div>
          <Scene />
        </div>
      </div>

      <main id="main" tabIndex="-1">
        <section className="section" id="how" aria-labelledby="route-h">
          <h2 id="route-h">From a donated blanket to a bed</h2>
          <ol className="route">
            <li>
              <span className="route__node"><Icon name="stock" size={22} /></span>
              <h3>Collection centre</h3>
              <p>Donations are logged. A volunteer claims a delivery and the items are reserved, not yet moved.</p>
            </li>
            <li>
              <span className="route__node"><Icon name="van" size={22} /></span>
              <h3>On the road</h3>
              <p>Stock moves only when the giver and the receiver both report the same count.</p>
            </li>
            <li>
              <span className="route__node"><Icon name="home" size={22} /></span>
              <h3>Shelter</h3>
              <p>The shelter counts what arrived. A difference is a dispute, not a rounding error.</p>
            </li>
          </ol>
        </section>

        <section className="section section--paper" aria-labelledby="change-h">
          <div className="split">
            <div>
              <h2 id="change-h">When the plan changes mid-route</h2>
              <p className="lead">
                Shelter A asks for 20 blankets and a volunteer sets off. On the way, the shelter lowers its request to 8. A simple tally says
                "8 delivered" and forgets the other 12.
              </p>
              <p className="lead">
                Here the delivery stays open and says exactly what is wrong. A coordinator redirects the 12 to another shelter, or orders
                them back, and only then can it close.
              </p>
            </div>
            <figure className="example">
              <figcaption className="eyebrow">Illustration, not real data</figcaption>
              <QtyBar run={EXAMPLE} />
              <div className="next next--block next--flat">
                <p className="next__why-title"><Icon name="lock" size={16} /> Cannot close yet</p>
                <p>12 blankets still with the volunteer.</p>
              </div>
            </figure>
          </div>
        </section>

        <section className="section" aria-labelledby="roles-h">
          <h2 id="roles-h">Built around three jobs</h2>
          <ul className="jobs">
            {ROLES.map(([icon, title, text]) => (
              <li key={title}>
                <Icon name={icon} size={26} />
                <div>
                  <h3>{title}</h3>
                  <p>{text}</p>
                </div>
              </li>
            ))}
          </ul>
        </section>

        <section className="cta">
          <h2>Run a delivery yourself.</h2>
          <p>Your own isolated copy, with fictional shelters and stock. It takes a few seconds and expires after a day.</p>
          <div className="hero__actions">
            <a className="btn btn--primary btn--large" href="#/guide">Start guided demo <Icon name="arrow" size={20} /></a>
            <a className="btn btn--outline btn--large" href="#/demo">Explore the application</a>
          </div>
        </section>
      </main>

      <footer className="sitefoot">
        <p>Blanket Run is a hackathon prototype. Every shelter, volunteer and quantity in the demo is fictional. The illustrations were drawn for this project.</p>
      </footer>
    </>
  );
}
